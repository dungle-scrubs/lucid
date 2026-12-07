---
number: 36
title: "HCN interpreter resolution and visible registration failures"
type: fix
status: Accepted for implementation
author: Kevin
date: 2026-12-07
version: v3
---

# RFC-36: HCN interpreter resolution and visible registration failures

## Abstract

Lucid runs a package-local HCN through its `#!/usr/bin/env node` shebang, so
every HCN operation depends on `node` being on the caller's PATH. Processes
not launched from an interactive shell often lack it: Claude Code sessions
started by a desktop app, and the launchd hub. When Node is missing, the
SessionStart hook cannot identify its native process, registers nothing,
and exits 0 without a visible message. A later publish from that session
finds no registration. Before RFC 34 it was refused with "No verified
native registration matches this process. Set up the native integration
and reconnect." Since RFC 34 the same reason, `registration-missing`,
silently records a terminal headless fallback, and the browser says the
session "has no Lucid integration". Neither message names the cause, and
the fallback cannot be undone after the cause is fixed.

This RFC makes Lucid choose the Node interpreter itself, distinguishes "a
registration was attempted and failed" from "no integration", and makes
that failure visible where the person is looking.

## Introduction

Scope: (1) interpreter resolution for a package-local HCN; (2) a recorded
registration failure and the publication outcome it produces; (3)
classification of HCN launch failures; (4) setup reporting. Out of scope:
HCN's model catalog, service definitions, registration authority and
ownership rules (ADR 0003, RFC 28), and the PATH seen by harnesses HCN
itself spawns (HCN owns harness launch, ADR 0005).

Motivation, observed 2026-12-07:

- Pro: T3 Code launches Claude Code with a PATH lacking mise's Node.
  `nativeOwner("claude")` runs `hcn inspect claude --runtime --prompt
  "Validate settings" --mode headless-turn`, which exits 127 with
  `env: node: No such file or directory`. The hook printed `owner-unknown:
  The Claude Code native process could not be verified.`, exited 0, and
  wrote no registration. Reproduced against a throwaway record root: no
  registration under that PATH, one with Node added.
- Mini: the hub pinned `LUCID_HCN` to an old HCN that rejected the
  `claudeConfigDir` key in its own configuration. HCN refused with plain
  stderr and exit 2. The browser showed "harness inspection is unavailable
  or returned malformed evidence".

## Terminology

RFC 2119 key words apply.

- **Package-local HCN**: HCN selected by lookup source `package-dependency`,
  `node_modules`, `node_modules(executable)` or `node_modules(cwd)`.
- **HCN entry**: the package's `dist/cli.js`, resolved through the package
  manifest, never through `node_modules/.bin/hcn` (which pnpm and other
  managers may write as a shell shim).
- **Interpreter**: the Node executable that runs the HCN entry.
- **Registration failure note**: a private record that one native session's
  registration was attempted and failed.

## Proposal

### 1. Interpreter resolution

For a package-local HCN, Lucid MUST resolve the HCN entry and spawn
`[interpreter, entry, ...argv]`, for both `spawn` and `spawnInteractive`.
The interpreter is the first configured of:

1. `LUCID_NODE`, when set and non-empty. It MUST be an absolute path.
2. `node_path` in the user configuration file. Same path rules as
   `records_dir`: absolute, or a leading `~/`.
3. `node` found on the process PATH (`Bun.which`).

A configured step (1 or 2) that does not name a regular, executable file
(`statSync().isFile()` and `accessSync(X_OK)`) MUST fail immediately with
code `hcn-interpreter-invalid`, naming the setting and the path. It MUST
NOT fall through to a later step. When step 3 finds nothing, the code is
`hcn-interpreter-missing`. Both messages name the resolved configuration
file path (XDG-aware) and say how to set `node_path` or `LUCID_NODE`.
Neither names a Node version: HCN owns its engine floor (ADR 0005, RFC 22).

`readUserConfig` adds `node_path` to its allowed top-level keys.
`createHubSettings` passes its `configLocation` to `prepareNodeHarness`.
`node_path` MUST be read by a helper that parses the configuration file for
that key alone, so a mistake in `[defaults]` or `hold_minutes` never breaks
HCN. The lookup takes injected environment, configuration location and
`which`, so tests never read the developer's file.

`LUCID_HCN` and a PATH `hcn` keep current behaviour: executed directly,
shebang and all.

Resolution MUST NOT throw from `nodeHarnessDeps` or `prepareNodeHarness`.
An interpreter problem is carried in `HarnessStartup.diagnostics` and is
raised by the first spawn as `HarnessSpawnError(cause, diagnostic)`. The
hub's settings and conversation reads stay available (docs/compatibility.md),
and `GET /api/defaults` reports the diagnostic instead of the generic
"could not be inspected".

### 2. Launch failures are classified without quoting stderr

The supervisor (`_hcn-supervise`) MUST report a spawn error to its parent
over the existing IPC channel as `{ spawnError: <errno code> }` before
exiting 1. The runner MUST classify:

- a supervisor `spawnError`, or an unsupervised spawn `error` event, as
  `hcn-launch-failed`, with the executable path and errno code as details;
- a process that exits nonzero having written no stdout line as
  `hcn-launch-failed`, with the exit code as detail.

This applies to every operation that spawns HCN: `inspect`, `streamTurn`,
`openSession`, context accounting and capabilities. Implementation rules
(review v2, N1):

- The supervisor wraps its `spawn` in `try/catch`, forwards a synchronous
  throw the same way, and waits for `process.send`'s callback before it
  resolves and disconnects.
- `HcnProcess` gains an optional `spawnError` promise, populated by a
  `message` listener registered before `"ready"` is sent, and by the
  unsupervised `error` event.
- `streamTurn`, `nativeApprovalStream` and `openSession` throw
  `HarnessSpawnError(cause, diagnostic)` on a launch failure instead of
  ending their iterators cleanly. An unavailable `ContextCount` gains an
  optional `diagnostic`.
- `openInteractive` marks a launch invoked only after `spawnInteractive`
  returns, so an interpreter failure is `spawn-not-attempted`, not
  `uncertain`.
- `test/server/unavailable-hcn.test.ts` changes its expected code for a
  missing `LUCID_HCN` from `inspection-unavailable` to `hcn-launch-failed`. Raw stderr stays out of
diagnostics (docs/compatibility.md). Lucid's own facts (path, errno, exit
code) are enough to say what failed.

### 3. Structured HCN refusals reach the person

HCN's `inspect --runtime` and `--argv` refusals currently write plain text
to stderr and exit 2. This RFC depends on an HCN change, tracked in HCN:
under `--json`, every refusal, configuration errors included, MUST emit
one `failure` event with an `issue` code (for configuration,
`config-invalid` with the offending key as a structured field). Lucid MUST
pass `--json` on inspection and decode the `failure` event in `readFacts`
and `inspectUnchecked`. `refusalDetail` MUST map known issue codes to a
plain explanation, naming a configuration key but never its value. Until
that HCN release is pinned, exit 2 with no stdout falls under the
`hcn-launch-failed` exit-code rule above, which still beats "malformed
evidence".

### 4. Diagnostic protocol

`CompatibilityDiagnostic.code` gains `hcn-interpreter-missing`,
`hcn-interpreter-invalid` and `hcn-launch-failed`. `HcnInstallation` gains
optional `interpreter: { path, source }`. Both are additive. Stored v1
diagnostics remain valid, and older builds render unknown codes as neutral
text (docs/compatibility.md). `parseCompatibilityDiagnostic` and the
browser's compatibility notice add the new codes and an "Interpreter" row.

### 5. Registration failure notes

**Writing.** When a Claude or Codex SessionStart, or a Pi `session_start`,
attempts registration and fails, the hook MUST write a note. A skip (subagent,
compaction, headless role) writes none. The note is written under
`withRegistrations` (preserving the registry-before-record lock order) to
`.registrations/failures/<sha256([interface, nativeSessionId])>.json` with
`atomicSidecar`. It is written only when `nativeSessionId` passes
`isWireId`. Content: interface, nativeSessionId, owner when known, reason,
optional diagnostic code, message (bounded to 300 characters, terminal
controls stripped) and time. Writing is best effort: when the registry is
busy or unavailable, the hook still returns its own result.

`nativeOwner` MUST return a discriminated result instead of swallowing its
error: `{ ok: true, owner }` or `{ ok: false, diagnostic? }`. The diagnostic
is absent when inspection succeeded but no ancestor matched. The note then
carries `hcn-interpreter-missing` and similar codes, and
`src/cli/hooks/announce.ts` follows the new shape.

**Reading.** `RegistrationAuthority` gains an optional
`callerSession: { interface, nativeSessionId }`. It is populated only for
parent-eligible callers: Claude `CLAUDE_CODE_SESSION_ID`, Pi
`PI_SESSION_ID`, Codex only when `CODEX_SESSION_ID === CODEX_THREAD_ID`,
and never under `LUCID_NATIVE_ROLE`. Codex's session ID MUST pass
`isWireId`. `CLAUDE_CODE_SESSION_ID` and `PI_SESSION_ID` are inherited by
Claude subagents and nested Pi processes, so such a child can also see the
note. That is acceptable, because `callerSession` is read only on the
refusal path and grants no registration, binding, listening or delivery
authority. When `withNativeRegistration` finds
no matching registration and `callerSession` is set, it reads that one
note. The read uses the same private-file checks as registrations
(`O_NOFOLLOW`, regular file, `0o600`, owner uid, 16 KiB cap). A note
matches only when its interface and session ID equal the caller's and,
when the note stores an owner, the caller's ancestry owns it.
`RegistrationAuthority` gains `callerAncestryOwns(owner)`, backed by the
same cached probe as `callerOwns`, so an injected probe also governs note
matching. `.registrations/failures/` gets the same private-directory check
as `.registrations/`. A failed check is ignored on read.
An unreadable or corrupt note is ignored. It never turns the result into
`registration-store-unavailable`.

**Outcome.** A matching note changes the reason to
`registration-failed` (new) with the message "This session's Lucid
connection failed when it started: <note message> <interface recovery>".
The interface recovery text is "Start a new Claude Code session or run
/clear." for Claude, "Start or resume the Codex session." for Codex, and
"Start a new Pi session." for Pi. `registration-failed` is not
`FALLBACK_FAILURE_REASON`, so publication records a retryable
`publication-connection-failed`, not a terminal headless fallback. The
browser already shows it through `observeConnection`'s
"Last connection attempt" branch. Without a note, `registration-missing`
and RFC 34's fallback are unchanged.

Stop, UserPromptSubmit and Pi `settled` hooks MUST stay silent on
`registration-failed`, as they are today on `registration-missing`, so a
broken session does not print on every turn.

**Removal.** A successful `registerNativeSession` removes the note for its
`(interface, nativeSessionId)` and any note of the same interface whose
stored owner equals the new registration's owner (`/clear` in one
process). Any registration operation MAY prune notes whose stored owner is
gone (`ownerPresence === false`) and ownerless notes older than 7 days.

### 6. Visible at session start

- Claude Code: SessionStart failure returns the existing
  `{ kind: "notice", message }`, emitted as `{ "systemMessage": ... }` with
  exit 0 (https://code.claude.com/docs/en/hooks). The session continues.
- Codex: `runCodexHook` and its dispatch gain the same `notice` path.
  Codex SessionStart accepts `systemMessage` with exit 0
  (https://developers.openai.com/codex/hooks).
- Pi: the extension's `session_start` handler shows a returned `refused`
  result through `ctx.ui?.notify?.(message, "warning")`. Changing the
  extension changes its hash, so Pi setup must be rerun. The release notes
  say so.

Desktop wrappers may not display these messages. Section 5 is the surface
that does not depend on them.

### 7. Setup reporting

`HookSetupResult` gains `interpreter: { path: string | null, source:
"env" | "config" | "path" | null, stable: boolean, hcnSource: string }`
for all three interfaces. `path` is the un-dereferenced path. `stable` is
false when the path lies inside a versioned install directory (for example
`mise/installs/node/<x.y.z>/` or Homebrew `Cellar/`). Setup's `status` is
unchanged. When `source` is `path` with no `node_path` or `LUCID_NODE`,
when `path` is null, or when `stable` is false, the human message adds one
warning and the exact `node_path = "..."` line to add, preferring a stable
path such as a shim or `lts` link. When `hcnSource` is `env` or `path`, the
message says `node_path` does not apply. For `pi-cli`, the message says Node
is used for headless continuation, not for session registration. Setup
MUST NOT write the configuration file: it is hand-authored.

## Alternatives considered

- **Run HCN under Lucid's embedded Bun.** HCN declares `engines.node` and
  depends on `koffi`, a native addon. An unsupported runtime trades a
  visible failure for silent drift.
- **Embed the build machine's Node path.** Wrong for the npm package and
  stale after toolchain upgrades.
- **Fix only machines** (link Node into `~/.local/bin`). Applied on one
  machine as an interim unblock. The next machine and launcher fail
  silently again.
- **Quote HCN's stderr in diagnostics.** Rejected by docs/compatibility.md.
  Structured refusals (section 3) carry the same information safely.
- **Keep `registration-missing` and thread the note's message into the
  fallback UI.** The fallback is terminal, so a person who fixes Node
  could never reconnect that record.

## Verification

- Deterministic: each interpreter step; invalid explicit settings failing
  without fallthrough; a pnpm-style `.bin` shim not used; `spawnError`
  forwarding; zero-stdout nonzero exit; additive diagnostic parsing of old
  and new codes; note write, match (session and owner rules), ignore when
  corrupt, removal on success, owner-exit and TTL pruning;
  `registration-failed` recording a retryable failure rather than a
  fallback; Claude and Codex `systemMessage`; Pi notify; setup's
  `interpreter` field.
- Live: a committed `scripts/smoke-registration-env.ts` runs the real
  Claude SessionStart hook against a throwaway root under a PATH without
  Node: with `node_path` set it registers; without it, it reports
  `hcn-interpreter-missing`, and a following publish records
  `registration-failed`.
- Docs: compatibility.md (codes, interpreter, launch rule), drivers.md
  (`node_path`), native-claude/codex/pi pages, architecture.md (fallback
  only without a failure note).

## Dependencies

- HCN: structured `failure` events for `inspect` refusals under `--json`
  (section 3). Lucid's pin bump re-captures fixtures as AGENTS.md requires.
  Sections 1, 2, 4-7 do not depend on it.

## Open questions

None. v1's questions are settled: `node_path` lives in the configuration
file beside `records_dir`, read in isolation; notes are pruned on owner
exit when an owner is stored, by 7-day TTL otherwise, and on successful
registration always.
