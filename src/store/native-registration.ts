import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  ownerPresence,
  type ProcessProbe,
  type ProcessSnapshot,
  readParentPid,
  readProcessOwner,
} from "../process-owner.js";
import type { NativeBinding } from "../protocol/connection.js";
import {
  connectionId,
  NATIVE_INTERFACES,
  type NativeInterface,
  parseNativeBinding,
  sameNativeHistory,
} from "../protocol/connection.js";
import { isWireId } from "../protocol/frames.js";
import type { ProcessOwner } from "../protocol/process-owner.js";
import { parseProcessOwner, sameProcessOwner } from "../protocol/process-owner.js";
import { atomicSidecar } from "./atomic-file.js";
import { classifyStoreFailure, type StoreFailureCode, validConversationId } from "./errors.js";
import { type AppendLock, acquireAppendLock, LockError } from "./flock.js";

export interface RegistrationAuthority {
  readonly callerOwns: (capture: NativeCapture) => boolean | undefined;
  readonly ownerPresence: (owner: ProcessOwner) => boolean | undefined;
  /** RFC 36: the caller's own native session, set only for parent-eligible
   * callers (Claude `CLAUDE_CODE_SESSION_ID`, Pi `PI_SESSION_ID`, Codex when
   * `CODEX_SESSION_ID === CODEX_THREAD_ID`, never under `LUCID_NATIVE_ROLE`).
   * It is read only on the refusal path and grants no registration, binding,
   * listening or delivery authority. */
  readonly callerSession?: {
    readonly interface: NativeInterface;
    readonly nativeSessionId: string;
  };
  /** RFC 36: whether the caller's ancestry reaches this owner. Backed by the
   * same cached probe as `callerOwns`, so one command reads one process view. */
  readonly callerAncestryOwns?: (owner: ProcessOwner) => boolean | undefined;
}

/** A lifecycle adapter supplies this after it has verified parent-session provenance. */
export type NativeCapture = Omit<NativeBinding, "generation" | "registrationId">;
export interface RegistrationFailure {
  readonly message: string;
  readonly ok: false;
  readonly reason:
    | StoreFailureCode
    | "invalid-registration"
    | "native-identity-conflict"
    | "owner-unknown"
    | "registration-busy"
    | "registration-failed"
    | "registration-missing"
    | "registration-store-unavailable"
    | "stale-registration";
}
type RegistrationResult<TValue> =
  | { readonly ok: true; readonly value: TValue }
  | RegistrationFailure;

/** RFC 36 section 5: one recorded registration failure, written by a hook
 * whose SessionStart registration was attempted and failed. */
export interface RegistrationFailureNote {
  readonly interface: NativeInterface;
  readonly nativeSessionId: string;
  /** The native owner, when the hook could corroborate one. */
  readonly owner?: ProcessOwner;
  readonly reason: string;
  /** A compatibility diagnostic code, such as `hcn-interpreter-missing`. */
  readonly diagnostic?: string;
  readonly message: string;
  /** Epoch milliseconds. */
  readonly time: number;
}

/** Ownerless notes are pruned after one week; notes with a stored owner when that owner is gone. */
const FAILURE_NOTE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const FAILURE_NOTE_MESSAGE_MAX = 300;

/** The recovery advice a matching note appends, per interface. */
const NOTE_RECOVERY: Partial<Record<NativeInterface, string>> = {
  "claude-cli": "Start a new Claude Code session or run /clear.",
  "codex-cli": "Start or resume the Codex session.",
  "pi-cli": "Start a new Pi session.",
};

/** RFC 36: the message a matching failure note yields, with its recovery advice. */
export function registrationFailureMessage(iface: NativeInterface, message: string): string {
  const recovery = NOTE_RECOVERY[iface];
  return recovery === undefined
    ? `This session's Lucid connection failed when it started: ${message}`
    : `This session's Lucid connection failed when it started: ${message} ${recovery}`;
}

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Bounded to 300 characters with terminal controls stripped, on write and on read. */
const failureNoteMessage = (message: string): string | null =>
  stripVTControlCharacters(message)
    .replace(/\p{Cc}/gu, "")
    .slice(0, FAILURE_NOTE_MESSAGE_MAX)
    .trim() || null;

function failureNoteKey(iface: NativeInterface, nativeSessionId: string): string {
  return createHash("sha256")
    .update(JSON.stringify([iface, nativeSessionId]))
    .digest("hex");
}

function failureNotePath(dir: string, iface: NativeInterface, nativeSessionId: string): string {
  return join(dir, "failures", `${failureNoteKey(iface, nativeSessionId)}.json`);
}

/** The private-directory check `.registrations/` itself gets, applied to `failures/`. */
function privateFailureDir(dir: string): string | null {
  try {
    const stat = lstatSync(join(dir, "failures"));
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      (stat.mode & 0o777) !== 0o700 ||
      stat.uid !== process.getuid?.()
    )
      return null;
    return join(dir, "failures");
  } catch {
    return null;
  }
}

function parseFailureNote(value: unknown): RegistrationFailureNote | null {
  if (!object(value)) return null;
  const message = typeof value.message === "string" ? failureNoteMessage(value.message) : null;
  const owner = value.owner === undefined ? undefined : parseProcessOwner(value.owner);
  if (
    typeof value.interface !== "string" ||
    !Object.hasOwn(NATIVE_INTERFACES, value.interface) ||
    typeof value.nativeSessionId !== "string" ||
    !isWireId(value.nativeSessionId) ||
    typeof value.reason !== "string" ||
    value.reason.length === 0 ||
    message === null ||
    typeof value.time !== "number" ||
    !Number.isSafeInteger(value.time) ||
    value.time <= 0 ||
    (value.owner !== undefined && owner === undefined) ||
    (value.diagnostic !== undefined && typeof value.diagnostic !== "string")
  )
    return null;
  return {
    interface: value.interface as NativeInterface,
    nativeSessionId: value.nativeSessionId,
    ...(owner === undefined ? {} : { owner }),
    reason: value.reason,
    ...(value.diagnostic === undefined ? {} : { diagnostic: value.diagnostic }),
    message,
    time: value.time,
  };
}

/** A note is read with the same private-file checks as a registration. Every
 * failed check, an unreadable file, and a corrupt body are ignored (RFC 36). */
function readFailureNote(path: string): RegistrationFailureNote | null {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = fstatSync(fd);
      if (
        !stat.isFile() ||
        stat.size > 16_384 ||
        (stat.mode & 0o777) !== 0o600 ||
        stat.uid !== process.getuid?.()
      )
        return null;
      return parseFailureNote(JSON.parse(readFileSync(fd, "utf8")));
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

/** The one note a refusal-path caller may read: its interface and session must
 * equal the caller's, and a stored owner must be the caller's ancestor. */
function matchingFailureNote(dir: string, authority: RegistrationAuthority): string | undefined {
  const session = authority.callerSession;
  if (session === undefined) return undefined;
  const failures = privateFailureDir(dir);
  if (failures === null) return undefined;
  const note = readFailureNote(
    join(failures, `${failureNoteKey(session.interface, session.nativeSessionId)}.json`),
  );
  if (note === null) return undefined;
  if (note.interface !== session.interface || note.nativeSessionId !== session.nativeSessionId)
    return undefined;
  if (note.owner !== undefined) {
    const owns =
      authority.callerAncestryOwns === undefined
        ? undefined
        : probeAuthority(authority.callerAncestryOwns, note.owner);
    if (owns !== true) return undefined;
  }
  return registrationFailureMessage(session.interface, note.message);
}

/** RFC 36: a successful registration retires its own note and any
 * same-interface note of the same owner (`/clear` in one process). */
function removeFailureNotes(dir: string, registration: NativeBinding): void {
  const failures = privateFailureDir(dir);
  if (failures === null) return;
  try {
    unlinkSync(failureNotePath(dir, registration.interface, registration.nativeSessionId));
  } catch {
    /* An absent note is the common case after a first successful start. */
  }
  let names: readonly string[];
  try {
    names = readdirSync(failures).filter((name) => /^[0-9a-f]{64}\.json$/.test(name));
  } catch {
    return;
  }
  for (const name of names) {
    const note = readFailureNote(join(failures, name));
    if (
      note?.owner === undefined ||
      note.interface !== registration.interface ||
      !sameProcessOwner(note.owner, registration.owner)
    )
      continue;
    try {
      unlinkSync(join(failures, name));
    } catch {
      /* Best effort: the registration itself already succeeded. */
    }
  }
}

/** RFC 36: registration operations prune notes whose stored owner is gone and
 * ownerless notes older than the TTL. */
function pruneFailureNotes(dir: string, authority: RegistrationAuthority, now: number): void {
  const failures = privateFailureDir(dir);
  if (failures === null) return;
  let names: readonly string[];
  try {
    names = readdirSync(failures).filter((name) => /^[0-9a-f]{64}\.json$/.test(name));
  } catch {
    return;
  }
  for (const name of names) {
    const note = readFailureNote(join(failures, name));
    if (note === null) continue;
    const stale =
      note.owner !== undefined
        ? probeAuthority(authority.ownerPresence, note.owner) === false
        : now - note.time > FAILURE_NOTE_TTL_MS;
    if (!stale) continue;
    try {
      unlinkSync(join(failures, name));
    } catch {
      /* Pruning is best effort; the next operation retries it. */
    }
  }
}

/** RFC 36 section 5: record one failed registration attempt. Best effort: a
 * busy or unavailable registry never changes the hook's own result. */
export function recordRegistrationFailure(root: string, note: RegistrationFailureNote): void {
  if (!isWireId(note.nativeSessionId)) return;
  const message = failureNoteMessage(note.message);
  if (message === null) return;
  try {
    withRegistrations(root, (dir) => {
      mkdirSync(join(dir, "failures"), { mode: 0o700, recursive: true });
      if (privateFailureDir(dir) === null) return;
      atomicSidecar(failureNotePath(dir, note.interface, note.nativeSessionId), {
        interface: note.interface,
        nativeSessionId: note.nativeSessionId,
        ...(note.owner === undefined ? {} : { owner: note.owner }),
        reason: note.reason,
        ...(note.diagnostic === undefined ? {} : { diagnostic: note.diagnostic }),
        message,
        time: note.time,
      });
    });
  } catch {
    /* Best effort: the hook's own result stands whatever the registry did. */
  }
}

/** Integration intent only. The record's listener-enabled action consumes this request. */
export interface NativeListenRequest {
  readonly actionId: string;
  readonly conversationId: string;
}

export interface NativeRegistrationAccess {
  readonly readListenRequest: () => RegistrationResult<NativeListenRequest | null>;
  readonly writeListenRequest: (request: NativeListenRequest | null) => RegistrationResult<void>;
}

interface RegistrationEntry {
  readonly binding: NativeBinding;
  readonly path: string;
  readonly request: unknown;
}

function parseListenRequest(value: unknown): NativeListenRequest | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const request = value as Record<string, unknown>;
  return connectionId(request.actionId) &&
    typeof request.conversationId === "string" &&
    validConversationId(request.conversationId)
    ? { actionId: request.actionId as string, conversationId: request.conversationId }
    : null;
}

/** A process with unreadable identity cannot be a registered owner: registration
 * corroborated the owner's full identity as the same user. The walk passes
 * through such a process by its parent PID and never matches it. */
export function callerAncestryOwns(
  owner: ProcessOwner,
  probe = readProcessOwner,
  parent = readParentPid,
  start = process.pid,
): boolean | undefined {
  let pid = start;
  const visited = new Set<number>();
  while (pid > 1 && visited.size < 64 && !visited.has(pid)) {
    visited.add(pid);
    const current = probe(pid);
    if (current === null) return false;
    if (current === undefined) {
      const next = parent(pid);
      if (next === undefined) return undefined;
      if (next === null) return false;
      pid = next;
      continue;
    }
    if (current.pid === owner.pid)
      return current.executable === owner.executable && current.startedAt === owner.startedAt;
    pid = current.parentPid;
  }
  return pid <= 1 ? false : undefined;
}
/** Requires ancestry and independent native-session proof; without an adapter it authorizes nothing.
 * Cache only caller ancestry within one command. Session and final owner checks stay fresh.
 * A hook that has already verified its parent passes the same process probe, so one command
 * reads one process view (RFC 28: the parent check and the registration corroborate together).
 * RFC 36: a caller session names the refusal-path note this authority may read. */
export function nativeRegistrationAuthority(
  verifySession: (capture: NativeCapture) => boolean | undefined = () => undefined,
  probe: ProcessProbe = readProcessOwner,
  session?: RegistrationAuthority["callerSession"],
): RegistrationAuthority {
  const snapshots = new Map<number, ReturnType<typeof readProcessOwner>>();
  const cached: ProcessProbe = (pid) => {
    if (!snapshots.has(pid)) snapshots.set(pid, probe(pid));
    return snapshots.get(pid) as ProcessSnapshot | null | undefined;
  };
  return {
    callerOwns: (capture) => {
      const ancestry = callerAncestryOwns(capture.owner, cached);
      return ancestry === true ? verifySession(capture) : ancestry;
    },
    ownerPresence: (owner) => ownerPresence(owner, cached),
    ...(session === undefined ? {} : { callerSession: session }),
    callerAncestryOwns: (owner) => callerAncestryOwns(owner, cached),
  };
}

const failure = (reason: RegistrationFailure["reason"], message: string): RegistrationFailure => ({
  message,
  ok: false,
  reason,
});

function probeAuthority<TIdentity>(
  probe: (identity: TIdentity) => boolean | undefined,
  identity: TIdentity,
): boolean | undefined {
  try {
    return probe(identity);
  } catch {
    return undefined;
  }
}

/** The registration lock precedes any record append lock acquired by the callback. */
function withRegistrations<TValue>(
  root: string,
  operation: (dir: string) => TValue,
): RegistrationResult<TValue> {
  const dir = join(root, ".registrations");
  let lock: AppendLock;
  try {
    mkdirSync(dir, { mode: 0o700, recursive: true });
    const stat = lstatSync(dir);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      (stat.mode & 0o777) !== 0o700 ||
      stat.uid !== process.getuid?.()
    )
      return failure(
        "registration-store-unavailable",
        "Native registration storage must be a private directory owned by this user.",
      );
    lock = acquireAppendLock(join(dir, "registry"), { privateFile: true, timeoutMs: 0 });
  } catch (cause) {
    if (cause instanceof LockError && cause.code === "lock-timeout")
      return failure(
        "registration-busy",
        "Native registration is being updated. Retry connection after the update finishes.",
      );
    return failure(
      "registration-store-unavailable",
      "Native registration could not be verified. Check access to its storage and retry connection.",
    );
  }
  try {
    return { ok: true, value: operation(dir) };
  } finally {
    lock.release();
  }
}

/** Serialize native history admission with registration and exact-record selection. */
export function withNativeSessionAdmission<TValue>(
  root: string,
  target: Pick<NativeBinding, "harness" | "nativeSessionId">,
  probe: RegistrationAuthority["ownerPresence"],
  operation: () => TValue,
): RegistrationResult<TValue> {
  const result = withRegistrations(root, (dir): RegistrationResult<TValue> => {
    let registrations: RegistrationEntry[];
    try {
      registrations = readRegistrations(dir);
    } catch {
      return failure(
        "registration-store-unavailable",
        "Native registrations could not be verified before launch.",
      );
    }
    for (const { binding } of registrations) {
      if (!sameNativeHistory(binding, target)) continue;
      const present = probeAuthority(probe, binding.owner);
      if (present !== false)
        return failure(
          present ? "native-identity-conflict" : "owner-unknown",
          "A native owner is open or could not be verified. Launch remains held.",
        );
    }
    // Admission observes registrations without retiring lifecycle or listening requests.
    return { ok: true, value: operation() };
  });
  return result.ok ? result.value : result;
}

function readRegistrations(dir: string): RegistrationEntry[] {
  return readdirSync(dir)
    .filter((name) => /^[0-9a-f]{64}\.json$/.test(name))
    .map((name) => readRegistration(join(dir, name)));
}

function readRegistration(path: string): RegistrationEntry {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.size > 16_384 ||
      (stat.mode & 0o777) !== 0o600 ||
      stat.uid !== process.getuid?.()
    )
      throw new Error("Invalid native registration file");
    const raw = JSON.parse(readFileSync(fd, "utf8"));
    const binding = parseNativeBinding(raw);
    if (!binding) throw new Error("Invalid native registration");
    return { binding, path, request: raw.listenRequest };
  } finally {
    closeSync(fd);
  }
}

export function registerNativeSession(
  root: string,
  capture: NativeCapture,
  authority: RegistrationAuthority = nativeRegistrationAuthority(),
): { readonly ok: true; readonly registration: NativeBinding } | RegistrationFailure {
  const registration = parseNativeBinding({
    ...capture,
    generation: crypto.randomUUID(),
    registrationId: crypto.randomUUID(),
  });
  if (!registration)
    return failure(
      "invalid-registration",
      "The native lifecycle callback has an unsupported identity or working folder.",
    );
  if (
    probeAuthority(authority.callerOwns, registration) !== true ||
    probeAuthority(authority.ownerPresence, registration.owner) !== true
  )
    return failure("owner-unknown", "The native owner could not be corroborated.");
  const result = withRegistrations(root, (dir): RegistrationResult<NativeBinding> => {
    try {
      atomicSidecar(
        join(dir, `${registrationKey(registration.interface, registration.owner)}.json`),
        registration,
      );
      // RFC 36: the session connected, so its failure note (and any note of the
      // same owner for this interface) no longer explains anything.
      removeFailureNotes(dir, registration);
      return { ok: true, value: registration };
    } catch {
      return failure(
        "registration-store-unavailable",
        "The native registration could not be saved. Check access to its storage.",
      );
    }
  });
  if (!result.ok) return result;
  return result.value.ok ? { ok: true, registration: result.value.value } : result.value;
}

function registrationKey(iface: NativeInterface, owner: ProcessOwner): string {
  // Canonical field order: the stored binding's owner is parsed to this order, so the
  // filename is stable whatever field order a caller's owner object carries.
  return createHash("sha256")
    .update(
      JSON.stringify([
        iface,
        { executable: owner.executable, pid: owner.pid, startedAt: owner.startedAt },
      ]),
    )
    .digest("hex");
}

/** RFC 28 step 1: `session_shutdown` removes the registration this owner
 * holds for this session. Anything else is left in place. */
export function removeNativeRegistration(
  root: string,
  iface: NativeInterface,
  owner: ProcessOwner,
  nativeSessionId: string,
): { readonly removed: boolean } | RegistrationFailure {
  const result = withRegistrations(
    root,
    (dir): RegistrationResult<{ readonly removed: boolean }> => {
      const path = join(dir, `${registrationKey(iface, owner)}.json`);
      let entry: RegistrationEntry;
      try {
        entry = readRegistration(path);
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === "ENOENT")
          return { ok: true, value: { removed: false } };
        return failure(
          "registration-store-unavailable",
          "The native registration could not be read. Shutdown removal was not performed.",
        );
      }
      const binding = entry.binding;
      if (binding.nativeSessionId !== nativeSessionId || !sameProcessOwner(binding.owner, owner))
        return { ok: true, value: { removed: false } };
      try {
        unlinkSync(path);
      } catch {
        return failure(
          "registration-store-unavailable",
          "The native registration could not be removed. Check access to its storage.",
        );
      }
      return { ok: true, value: { removed: true } };
    },
  );
  // withRegistrations wraps the callback's own RegistrationResult; unwrap both layers.
  const outcome = result.ok ? result.value : result;
  return outcome.ok ? outcome.value : outcome;
}

export function withNativeRegistration<TValue>(
  root: string,
  reference: unknown,
  operation: (registration: NativeBinding, access: NativeRegistrationAccess) => TValue,
  authority: RegistrationAuthority = nativeRegistrationAuthority(),
): RegistrationResult<TValue> {
  if (reference !== undefined && !connectionId(reference))
    return failure("invalid-registration", "The registration reference is invalid.");
  const result = withRegistrations(root, (dir): RegistrationResult<TValue> => {
    let registrations: RegistrationEntry[];
    try {
      registrations = readRegistrations(dir).flatMap((registration) => {
        const alive = probeAuthority(authority.ownerPresence, registration.binding.owner);
        if (alive !== false) return [registration];
        unlinkSync(registration.path);
        return [];
      });
      pruneFailureNotes(dir, authority, Date.now());
    } catch {
      return failure(
        "registration-store-unavailable",
        "A native registration is unreadable or invalid. Connection cannot be verified until its storage is repaired.",
      );
    }
    const matches: RegistrationEntry[] = [];
    let unknown = false;
    for (const registration of registrations) {
      const owns = probeAuthority(authority.callerOwns, registration.binding);
      if (owns === undefined) unknown = true;
      if (owns === true) matches.push(registration);
    }
    if (unknown && matches.length === 0)
      return failure("owner-unknown", "The calling native session could not be verified.");
    if (matches.length > 1)
      return failure(
        "native-identity-conflict",
        "More than one native registration matches this process. Resolve the conflicting registrations before connecting.",
      );
    const entry = matches[0];
    if (!entry) {
      // RFC 36: with no matching registration, a parent-eligible caller reads
      // its own failure note. An ignored note leaves the reason unchanged.
      const failed = matchingFailureNote(dir, authority);
      if (failed !== undefined) return failure("registration-failed", failed);
      return failure(
        "registration-missing",
        "No verified native registration matches this process. Set up the native integration and reconnect.",
      );
    }
    const registration = entry.binding;
    if (reference !== undefined && registration.registrationId !== reference)
      return failure(
        "stale-registration",
        "The native registration changed. Reconnect from the intended session.",
      );
    if (probeAuthority(authority.ownerPresence, registration.owner) !== true)
      return failure("owner-unknown", "The native owner could not be corroborated.");
    let active = true;
    let request = entry.request;
    const access: NativeRegistrationAccess = {
      readListenRequest: () => {
        if (!active) return failure("stale-registration", "The registration operation has ended.");
        if (request === undefined || request === null) return { ok: true, value: null };
        const parsed = parseListenRequest(request);
        return parsed
          ? { ok: true, value: parsed }
          : failure(
              "registration-store-unavailable",
              "The listening request is invalid. Explicitly resume listening for the intended conversation.",
            );
      },
      writeListenRequest: (next) => {
        if (!active) return failure("stale-registration", "The registration operation has ended.");
        const parsed = next === null ? null : parseListenRequest(next);
        if (next !== null && !parsed)
          return failure("invalid-registration", "The listening request is invalid.");
        try {
          atomicSidecar(entry.path, { ...registration, listenRequest: parsed });
          request = parsed;
          return { ok: true, value: undefined };
        } catch {
          return failure(
            "registration-store-unavailable",
            "The listening request could not be saved. Check access to native registration storage.",
          );
        }
      },
    };
    try {
      return { ok: true, value: operation(registration, access) };
    } catch (cause) {
      const reason = classifyStoreFailure(cause) ?? "record-write-failed";
      const message =
        reason === "record-busy"
          ? "The conversation is busy. Retry the connection operation after the current write finishes."
          : reason === "record-unreadable"
            ? "The conversation history could not be read. Connection remains unverified."
            : "The connection operation could not be saved. Check access to the conversation before retrying.";
      return failure(reason, message);
    } finally {
      active = false;
    }
  });
  return result.ok ? result.value : result;
}
