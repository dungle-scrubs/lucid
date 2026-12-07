import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatch } from "../../src/cli/dispatch.js";
import { captureCodexAuthor, runCodexHook } from "../../src/cli/hooks/codex.js";
import { nativeCommandAuthority } from "../../src/cli/native-context.js";
import type { CompatibilityDiagnostic } from "../../src/harness/compatibility.js";
import type { NativeOwnerResult } from "../../src/harness/native-owner.js";
import { readProcessOwner } from "../../src/process-owner.js";
import {
  registrationFailureMessage,
  withNativeRegistration,
} from "../../src/store/native-registration.js";

test("the native hook CLI parses stdin and shows a failed SessionStart registration in the session", async () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-codex-hook-cli-"));
  try {
    const output: string[] = [];
    const errors: string[] = [];
    expect(
      await dispatch(["_codex-hook"], {
        codexHookFn: (records, payload, options) =>
          runCodexHook(records, payload, {
            ...options,
            native: { owner: async () => ({ ok: false }), role: undefined },
          }),
        onOutput: (line) => output.push(line),
        onStderr: (line) => errors.push(line),
        readStdinFn: async () =>
          JSON.stringify({
            cwd: root,
            hook_event_name: "SessionStart",
            session_id: "native-author",
            source: "startup",
          }),
        rootDir: root,
      }),
    ).toEqual({ kind: "codex-hook" });
    // RFC 36: the failure is visible as a systemMessage, and the session continues (exit 0).
    expect(output).toEqual([
      JSON.stringify({
        systemMessage: registrationFailureMessage(
          "codex-cli",
          "The Codex native process could not be verified.",
        ),
      }),
    ]);
    expect(errors).toEqual([]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("unknown SessionStart sources explain the unsupported callback while compact stays non-registering", async () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-codex-source-"));
  try {
    const deps = {
      owner: async (): Promise<NativeOwnerResult> => ({ ok: false }),
      role: undefined,
    };
    const payload = { cwd: root, hook_event_name: "SessionStart", session_id: "native-author" };
    expect(
      await captureCodexAuthor(root, { ...payload, source: "unknown-source" }, deps),
    ).toMatchObject({ ok: false, reason: "invalid-registration" });
    expect(await captureCodexAuthor(root, { ...payload, source: "compact" }, deps)).toEqual({
      ok: true,
      skipped: true,
    });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("Stop and Interrupt resolve the existing registration without creating a lifecycle generation", async () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-codex-stop-"));
  try {
    const owner = readProcessOwner(process.pid);
    if (!owner) throw new Error("Test process identity unavailable");
    const deps = { owner: async () => ({ ok: true, owner }), role: undefined };
    const identity = { cwd: root, session_id: "native-author" };
    const start = await captureCodexAuthor(
      root,
      { ...identity, hook_event_name: "SessionStart", source: "startup" },
      deps,
    );
    const stop = await captureCodexAuthor(root, { ...identity, hook_event_name: "Stop" }, deps);
    expect(stop).toEqual(start);
    expect(stop).toHaveProperty("registration");
    expect(
      await captureCodexAuthor(root, { ...identity, hook_event_name: "Interrupt" }, deps),
    ).toEqual(start);
    expect(
      await captureCodexAuthor(
        root,
        { ...identity, session_id: "unknown-author", hook_event_name: "Stop" },
        deps,
      ),
    ).toMatchObject({ ok: false, reason: "registration-missing" });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("failed native inspection returns an owner-unknown result and records why", async () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-codex-inspection-"));
  try {
    const diagnostic: CompatibilityDiagnostic = {
      v: 1,
      code: "hcn-interpreter-missing",
      harness: null,
      hcn: { lookupRoot: null, path: null, source: null },
      message:
        "Lucid could not find Node to run HCN: no node executable is on this process's PATH.",
      observedAt: new Date().toISOString(),
      operation: "starting HCN",
      origin: "runtime-start",
      remedy:
        'Set node_path = "/absolute/path/to/node" in the Lucid configuration file, then try again.',
      scope: "runtime",
      severity: "error",
    };
    const failed = await captureCodexAuthor(
      root,
      {
        cwd: root,
        hook_event_name: "SessionStart",
        session_id: "codex-author",
        source: "startup",
      },
      { owner: async () => ({ ok: false, diagnostic }), role: undefined },
    );
    expect(failed).toMatchObject({ ok: false, reason: "owner-unknown" });
    if (failed.ok) throw new Error("Expected a failed registration");
    expect(failed.message).toContain("could not find Node to run HCN");
    const [noteName] = readdirSync(join(root, ".registrations", "failures"));
    if (!noteName) throw new Error("Missing failure note");
    expect(
      JSON.parse(readFileSync(join(root, ".registrations", "failures", noteName), "utf8")),
    ).toMatchObject({
      interface: "codex-cli",
      nativeSessionId: "codex-author",
      reason: "owner-unknown",
      diagnostic: "hcn-interpreter-missing",
    });
    // A later parent-eligible command from that session reads the note (RFC 36).
    expect(
      withNativeRegistration(
        root,
        undefined,
        () => "unexpected",
        nativeCommandAuthority({
          codexSessionId: "codex-author",
          codexThreadId: "codex-author",
          role: undefined,
        }),
      ),
    ).toMatchObject({ ok: false, reason: "registration-failed" });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("a skipped or non-wire Codex SessionStart writes no failure note", async () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-codex-note-skip-"));
  try {
    const start = {
      cwd: root,
      hook_event_name: "SessionStart",
      session_id: "codex-author",
      source: "startup",
    };
    const failing = { owner: async () => ({ ok: false as const }), role: undefined };
    for (const skipped of [
      { ...start, agent_id: "child-thread" },
      { ...start, source: "compact" },
    ])
      expect(await captureCodexAuthor(root, skipped, failing)).toEqual({ ok: true, skipped: true });
    expect(await captureCodexAuthor(root, start, { ...failing, role: "headless" })).toEqual({
      ok: true,
      skipped: true,
    });
    // A Stop failure writes no note: only SessionStart registrations do.
    expect(
      await captureCodexAuthor(root, { ...start, hook_event_name: "Stop" }, failing),
    ).toMatchObject({ ok: false, reason: "owner-unknown" });
    expect(existsSync(join(root, ".registrations", "failures"))).toBe(false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("Codex SessionStart registers the exact callback session for its parent tool commands", async () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-codex-start-"));
  try {
    const owner = readProcessOwner(process.pid);
    if (!owner) throw new Error("Test process identity unavailable");
    const result = await captureCodexAuthor(
      root,
      {
        cwd: root,
        hook_event_name: "SessionStart",
        session_id: "codex-author",
        source: "startup",
      },
      { owner: async () => ({ ok: true, owner }), role: undefined },
    );
    expect(result).toMatchObject({
      ok: true,
      registration: {
        nativeSessionId: "codex-author",
        owner: {
          executable: owner.executable,
          pid: owner.pid,
          startedAt: owner.startedAt,
        },
        workingDirectory: root,
      },
    });
    const authority = nativeCommandAuthority({
      codexSessionId: "codex-author",
      codexThreadId: "codex-author",
      role: undefined,
    });
    expect(
      withNativeRegistration(root, undefined, (binding) => binding.nativeSessionId, authority),
    ).toEqual({ ok: true, value: "codex-author" });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("a subagent callback carrying the parent session cannot replace its registration", async () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-codex-subagent-"));
  try {
    const owner = readProcessOwner(process.pid);
    if (!owner) throw new Error("Test process identity unavailable");
    const payload = {
      cwd: root,
      hook_event_name: "SessionStart",
      session_id: "codex-author",
      source: "startup",
    };
    const deps = { owner: async () => ({ ok: true, owner }), role: undefined };
    const first = await captureCodexAuthor(root, payload, deps);
    expect(first.ok && "registration" in first).toBe(true);
    if (!first.ok || !("registration" in first)) throw new Error("Missing parent registration");
    const child = await captureCodexAuthor(root, { ...payload, agent_id: "child-thread" }, deps);
    expect(child).toEqual({ ok: true, skipped: true });
    for (const event of ["SubagentStart", "SubagentStop"]) {
      expect(await captureCodexAuthor(root, { ...payload, hook_event_name: event }, deps)).toEqual({
        ok: true,
        skipped: true,
      });
    }
    const authority = nativeCommandAuthority({
      codexSessionId: "codex-author",
      codexThreadId: "codex-author",
      role: undefined,
    });
    expect(withNativeRegistration(root, undefined, (binding) => binding, authority)).toEqual({
      ok: true,
      value: first.registration,
    });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("a new native lifecycle invalidates prior command identity without carrying its registration", async () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-codex-lifecycle-"));
  try {
    const owner = readProcessOwner(process.pid);
    if (!owner) throw new Error("Test process identity unavailable");
    const deps = { owner: async () => ({ ok: true, owner }), role: undefined };
    const first = await captureCodexAuthor(
      root,
      { cwd: root, hook_event_name: "SessionStart", session_id: "old-session", source: "startup" },
      deps,
    );
    expect(first.ok && "registration" in first).toBe(true);
    const next = await captureCodexAuthor(
      root,
      { cwd: root, hook_event_name: "SessionStart", session_id: "new-session", source: "clear" },
      deps,
    );
    expect(next).toMatchObject({ ok: true, registration: { nativeSessionId: "new-session" } });
    const authority = nativeCommandAuthority({
      codexSessionId: "old-session",
      codexThreadId: "old-session",
      role: undefined,
    });
    expect(withNativeRegistration(root, undefined, () => "unexpected", authority)).toMatchObject({
      ok: false,
      reason: "registration-missing",
    });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
