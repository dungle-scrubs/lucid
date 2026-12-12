# Drivers and harness selection

The server appends input and preferences. A driver runs the agent through
`HarnessRunner`: `openSession`, `streamTurn`, `inspect`, and `capabilities`.
Everything about harness invocation and decoding stays in [src/harness](../src/harness/index.ts).

## Profiles

| Profile | Ownership and delivery |
|---|---|
| `interactive` | A human owns the process. Hooks attach and inject at boundaries; lucid does not respawn it. |
| `headless-session` | lucid owns a persistent harness session. Queue inputs wait; supported steer and answer inputs can reach a running turn. |
| `headless-turn` | lucid starts one process per turn. Inputs queue; steer and answer are unsupported. |

For interactive sessions, the implemented ladder uses hooks when available
and otherwise observe-only delivery. The cooperative drop-file rung exists
but remains disabled by `A003_GATE_OPEN`. Do not present it as available.
Project-scope hooks must coexist with other project hooks. Nested smoke
sessions use project settings and unset `HERDR_ENV`. Hook delivery bounds
apply to UTF-8 bytes after JSON escaping; invoke commands as argument arrays.

## Lucid request guidance

Lucid requests carry prose guidance to read and inspect as needed while only
creating or modifying the Lucid artifact. They instruct the agent not to
change project files or implement code changes. This applies to work requested
through Lucid, not work requested separately in the interactive terminal.

Headless prompts carry this guidance on each task request, including resumed
turns and later inputs in a persistent session. Interactive hooks include it
with ordinary feedback and comparison notes. Structured answers to an open
harness question retain their raw answer format within the current request.
The guidance is included before context accounting and hook size checks.

This is model guidance, not deterministic enforcement. Lucid does not change
harness permissions or require enforcement capabilities for this policy.

## hcn boundary

lucid spawns `hcn --json`, consumes NDJSON, and keeps unknown event kinds.
It does not import hcn's normalizer or reconstruct descriptors above the
harness seam. hcn supervises one process; lucid owns conversation delivery
and its queue across processes. Every source exposes a settlement promise.
The runtime retains its executor lease until all sources it opened have
finished process cleanup, including sources replaced during a settings
change. A shutdown during replacement closes the new source before it can
be installed. Startup observer failure also closes and awaits the source.
The harness seam bounds inspection and process cleanup; an inspection can
be cancelled without releasing executor ownership ahead of its child.
Capability claims retain their provenance:
`runtime-verified`, `curated`, or `unknown`. Unknown does not imply support.

Binary resolution happens once: `LUCID_HCN`, then the repository's
`node_modules/.bin/hcn`, then PATH. The chosen binary is logged. The exact
package pin and recorded fixtures move together as build inputs. Runtime
admission uses HCN operation results without comparing versions. See
[AGENTS](../AGENTS.md) and [operation feedback](compatibility.md) for HCN
authority, operation errors, and recovery rules.

## Comparison delivery

A historical comparison note uses the selected driver and existing queue
boundary. Headless sessions prepare it immediately before send; headless
turns prepare it before spawn, including a fresh fallback after refused
session recall. Interactive hooks prepare it at their delivery boundary.
Each supplies artifact emission teaching, historical source and reviewed
versions, and the complete current document. Only the dispatch version is
the next emission's `replaces` target. Human saves and agent-authored current
documents are included regardless of prior context delivery.

Preparation verifies a fresh snapshot and hash and applies the existing
document and encoded transport limits. Missing, busy, unreadable, older,
unverifiable, oversized, or unsupported context holds the input. It records
queued disposition and a nonterminal `E-COMP-07` error naming the input,
artifact, failed head, observed cause, and applicable recovery. It records
neither applied nor rejected and sends no truncated or historical substitute.

Held inputs keep their original acceptance order while eligible inputs run.
All-held queues remain idle. Within one participation, only a strictly newer
artifact head permits another attempt. An explicit new attachment permits
one attempt on the same repaired head. Replays, heartbeats, timers, and later
ordinary inputs cannot retry a hold. Hooks reconstruct holds from the current
attachment epoch's durable errors. Success clears the active held explanation;
prior errors stay in history. No hold causes automatic takeover or reopening.

Observe-only and cooperative delivery cannot send comparison context. Changing
a preference does not convert an interactive session into a managed one.
Hook reasons must fit whole within 4,000 UTF-8 bytes after JSON escaping.
Ordinary hook delivery also preserves its input identity and full text;
oversized ordinary input remains pending with an explicit injection refusal.
Creating chunk inputs is not a substitute for transporting their bytes.

## Preference and actual driver

New hub conversations save a complete selection in `driver.json`: version 1,
harness, concrete model, effort, profile, optional provider, and revision.
Settings are separate from the actual driver recorded in the log.

`POST /api/conversations/:id/driver` requires the browser token and
`expectedRevision`. It replaces the complete bundle and clears an omitted
provider. Stale revisions return 409 (E-HUB-02); incomplete or unsupported
choices return 400 (E-HUB-03). hcn inspection validates model aliases, effort,
provider, and session support before writing. Aliases resolve to concrete model
IDs. Saving uses the record lock and a synced atomic sidecar replacement.

Older partial preferences remain readable. Opening computes compatible
completion without writing: saved choice, compatible actual driver, then user
default. Explicit changes and accepted submissions save the completion. A
concurrent explicit update wins over legacy completion. Malformed saved fields
remain visible and block execution until repaired; they never become defaults.

The conversation projection keeps these separate:

- `driver`: what runs now, from the log.
- `driverPreference`: what the person chose, or null.
- `driverChoices`: model and effort vocabularies from hcn inspect, aliases
  resolved, plus extensibility and provider support. For pi, hcn also
  reads the installed stores (`models.json` plus `models-store.json`
  under `PI_CODING_AGENT_DIR`) and serves the provider/model pairs ahead
  of the curated baseline. These are cached for the server process. Do
  not create a second vocabulary registry.

A dimension the harness cannot express is absent from its controls. An
extensible model vocabulary permits free entry. For pi the Model control
shows provider-qualified labels (`lmstudio/qwen3.6-...`); picking one
splits it into the model plus provider fields. Save-time validation is
shape-only - only the native spawn decides availability. Changing the browser
preference never changes a running interactive process or starts a driver.
The full settings editor can select an interactive profile for a human-owned
terminal session. A headless command refuses that selection rather than
starting a different mode.

## User defaults and creation

Read `$XDG_CONFIG_HOME/lucid/config.toml`. If XDG_CONFIG_HOME is unset,
empty, or relative, use `~/.config/lucid/config.toml`:

```toml
version = 1
records_dir = "~/.lucid/records"
# node_path = "/absolute/path/to/node"   # optional, see below

[defaults]
harness = "claude"
model = "opus"
effort = "high"
profile = "headless-turn"
```

These values are also the built-ins. A missing file uses them. Invalid TOML,
versions, keys, or choices are shown as errors. Paths are literal: only the
leading `~/` in records_dir and node_path expands. No shell or environment interpolation
runs. Explicit creation dimensions override user defaults, then built-ins.
A complete explicit bundle can bypass invalid defaults while the configuration
error remains visible. Defaults are reread for each new creation and never
rewrite an existing complete selection. Changing the root requires restart;
an explicit root or LUCID_ROOT continues to override the configured root.

`node_path` names the Node that runs a package-local HCN. Lucid launches
that HCN as `node <entry>` rather than through its `#!/usr/bin/env node`
shebang, because processes started outside an interactive shell (a desktop
app's Claude Code session, the launchd hub) often have no `node` on PATH.
The interpreter is the first of: `LUCID_NODE` (an absolute path), then
`node_path` (absolute or a leading `~/`), then `node` on PATH. A set value
that does not name an executable file fails with `hcn-interpreter-invalid`
instead of falling through; nothing found fails with
`hcn-interpreter-missing`. `node_path` is read on its own, so a mistake
elsewhere in the file never stops HCN. `LUCID_HCN` and a PATH `hcn` are run
directly and ignore both settings. Lucid checks no Node version; HCN owns
its engine floor. `lucid connection setup` reports which Node its hooks will
use (`interpreter` in `--json`) and, when that Node came only from the
current shell's PATH, was not found, or lives in a versioned install folder
an upgrade removes, prints the exact `node_path` line to add. Setup never
writes the configuration file.

`GET /api/defaults` returns selected defaults, inspection choices, configuration
errors, and whether a root change needs restart. `POST /api/conversations`
accepts a client creationId, absolute workingDirectory, and optional settings.
It returns the same conversationId for an identical retry, including after a
lost response or restart. The browser retains uncertain requests until retry
or explicit discard. Discard does not delete a conversation already created.
Creation and opening start no harness or model call. Submitting an accepted
prompt requests a worker to start or resume the saved selection.

The working folder and repository project are saved separately. In a nested
repository the nearest repository owns the project; outside Git the folder
itself is the project. `POST /api/conversations/:id/location` repairs the
folder with expectedRevision. Location errors use E-HUB-04. Reads never guess
or rewrite missing folder metadata.

## Applying a preference

At startup, an explicit `--harness` or `LUCID_HARNESS` wins over the preference
and pins that dimension for the process lifetime. Preference wins over the
default on unpinned dimensions. Model, provider, and effort currently come
from preference or hcn defaults.

At the next queue-input boundary, compare unpinned dimensions and reopen
through the shared driven-conversation lifecycle if they changed. Never
interrupt a running turn for a preference. Steer and answer stay on the
current driver, including when idle. An interactive session never respawns.

A refused change stops the driver and leaves the input pending. Record the
failure and preserve the selected settings. Never reopen the previous driver
or start a fresh session automatically after a refusal.

## Session recall

The record keeps session IDs per harness, reported on identity events.
Attach returns only the session ID for the requested harness. Same-harness
reopen uses its own hint; switching harnesses never carries the other
harness's session ID across. A harness with no recorded session starts fresh
with outstanding inputs replayed and the complete recorded context prepared
through the verified accounting path below.

Every later headless turn resumes the latest native identity for its harness.
Each launch uses the exact saved working folder. A missing folder blocks
execution. A refused resume leaves the input and settings pending for recovery.
Input idempotence and event replay watermarks remain separate from native recall.

Named interactive sources record their native identity with the producing
epoch, turn, and corroborated process owner. The latest participation survives
detach even if no identity arrived. A living terminal remains protected after
detach or lease expiry. Unknown ownership blocks takeover. Once departure is
confirmed and an executor lease is held, its captured session can continue in
headless-turn mode with a recorded mode-change notice. The worker records its
own process identity on attachment.

See [honor tests](../test/modes/honor.test.ts),
[session prompts](../test/modes/session-prompts.test.ts),
[harness runner tests](../test/harness/hcn-runner.test.ts), and
[driver endpoint tests](../test/server/driver.test.ts).

## Recorded context preparation

The context projection quotes accepted messages, recorded tool results,
questions, partial replies, and failures with their record IDs and source
provenance. Current artifact versions remain mandatory material. The pending
accepted prompt stays separate from historical requests. Protocol identity
envelopes and record credentials do not enter the projection. Arbitrary
sensitive text already written in conversation content is not scrubbed.
Quoted inputs retain their delivery status; quoting outstanding work does
not execute it. Partial token fragments are marked as possibly containing
gaps, and interrupted turns retain that status. Unclassified event content,
including an unsupported payload shape for a known kind, holds preparation
until an upgraded projector can read it. Attachment references encoded in
input text remain quoted with that input; unreferenced uploaded blobs do not
become conversation context. The projected offer copies files referenced by
human chat messages and annotations. Each manifest entry identifies its
input and blob. An annotation also carries a note index. Files on chat
messages are explicit metadata, so quoted annotation examples do not add
files to the offer. Managed preparation checks the offered bytes against
each recorded size and digest before dispatch. Missing or changed chat
files hold the turn. Native preparation requires verified local file access
for both current and historical attachments. Historical paths remain quoted data; the manifest names current
copies or explicitly reports a missing file. Different blobs with the same
filename retain separate copies. The offered text is also returned for budget
accounting before dispatch.

An offered copy lives in a private temporary directory outside the record.
`lucid context <offered-directory> [--offset BYTE] [--bytes COUNT] [--lines COUNT] [--json]`
reads that copy directly, without HTTP or record access. Each read returns at
most 65,536 bytes on UTF-8 boundaries, with nextOffset and done; `--lines` ends
the slice at the earlier of `--bytes` and the byte just after that many
newlines, for readers that truncate output by lines as well as bytes. Each read that starts
within the prefix already read in order extends that prefix in a private
`progress.json`; other reads are served and do not count. A native
reference offer uses this record to refuse an answer before its copy was
read to the end. Keep the copy
for the active execution and remove it when that execution closes.
Use its attachmentsDir with the existing attachment delivery operation so
both copies share one lifetime. Copies carry process provenance in their
directory name. The next preparation reaps copies whose owner has departed;
live owners and unknown ownership are retained. This also covers a crash
before the attempt's first durable write.
Failure to remove an unrelated orphan emits a cleanup warning and does not
block preparation of this conversation.

The store records offered and confirmed context per actual native session
and supplying turn. Managed offers retain their input and attempt identity;
other turns require no synthetic input. A durable successful terminal event
can confirm the offer. Merely offering context does not advance coverage.
Confirmation includes the turn's own output, stopping at concurrent input
or another turn's events that the captured context did not supply. Repeated
confirmation is idempotent and survives reopening the record.
The reducer derives these limits from compressed input/turn ranges, so
replay enforces the same gap check as the live writer. Native identity and
terminal evidence are retained by supplying turn, independent of the most
recent session for that harness.
Context entries have their own envelope source, so a reader without this
extension can carry them. A confirmation names the harness, actual native
session, source range, supplying turn, managed attempt when applicable, and
successful terminal evidence. Recovery can confirm a completed managed turn
from its pre-dispatch attempt snapshot even if it lost the later offer write.

After executor takeover, `reconcileExecution` settles an abandoned attempt
under the append lock. A recorded successful terminal settles the attempt;
an unsuccessful terminal preserves partial output as a failed attempt. No
terminal evidence means uncertain, including loss before process creation.
Recovery never appends another copy of the input or dispatches it again.
An exact repeated settlement is a no-op, and stale attempts are refused.

An attempt covers one harness turn. Successful termination includes hcn's
`awaiting-input` result: the asking turn completed, while its question stays
in the transcript. This does not claim that the person's whole task is
finished. Their answer is a new input that continues the conversation; it
does not require repeating the already acknowledged asking turn.

The production browser server enables managed dispatch through these
preparation APIs. Accepted input authorizes work; opening a page does not.

`HarnessRunner.countContext` asks the selected hcn executable to account for
the complete prepared prompt, including native session occupancy when resuming.
The result names the measured model and executable path. A changed model,
unknown budget, malformed response, or failed probe holds preparation. No
model capacity table or text-to-token estimate lives in Lucid. Accounting
uses the same cwd, saved choices, resume ID, and isolation as the intended
operation. Its bounded process has cancellation, output limits, and forced
cleanup. Structured refusal codes survive; raw process diagnostics do not.
This HCN mechanism is detected separately from mode support. HCN decides
which selections support accounting. Selections without accounting or declared
native management stay held using HCN's operation result. Lucid never compares
executable versions or substitutes an estimated budget.

Both headless profiles accept a pre-dispatch preparation callback. It supplies
the complete prepared prompt, including protocol teaching and current
artifact bytes. The host appends nothing afterward. A held input keeps its
queued disposition and permits later eligible work. Persistent processes
start only after the first ready input, including an initial steer. Saved
driver changes still apply after held preparation. A refused prepared send
ends the source with a startup failure and preserves the input; it never
silently opens a fresh session. Store failures retain their own classification.
The stall watch starts when prepared work reaches the harness, not while
context is held. A persistent turn crosses its boundary once, at its terminal
event, even when its stream closes after the next send.
The callback receives an abort signal for source shutdown and must bound its
own preparation operations. Mid-turn legacy steers and answers retain their
existing delivery path; they are not prepared queued dispatches.

Managed headless turns may use native context management when hcn declares
`nativeContextManagement: { kind: "auto-compaction", modes: ["headless-turn"] }`
for the requested mode. This route
renders the complete captured context, keeps the offered source copy, and
records accounting as null. It does not run a local count or summary. HCN decides which harnesses declare this capability.
Native resume and the prepared-execution fence still apply. Selected model flags
are validated and passed through hcn; observed model agreement is not measured
on this route. Native compaction handles thread growth and can still reject an
oversized incoming request. Fresh recovery is not a capacity repair. A native context
failure preserves the input and records the existing failure outcome, without
automatic retry, replacement session, or truncation. Missing or malformed
capabilities and every other mode retain the preflight path below.

`createContextPreparer` accounts for the renderer's complete prompt. When
history exceeds the verified budget, it starts with the last four human/assistant
messages and every entry after them, narrowing to the most recent message
when needed to fit. It always retains all mandatory current content and the
pending input. Older content is summarized through the selected model in a
separate tool-free temporary directory, without a working native session ID.
Every summary request is counted with the same isolated choices before it
runs. Large source entries split between Unicode code points with source IDs and
offsets. Preparation permits at most six passes, 64 summary operations, and
256 accounting requests; each output is bounded to 16,000 characters and
each summary operation has a 300-second hcn deadline. A
character limit bounds transport allocation only and never estimates tokens.

The preparer retains up to 16 first-pass derived summaries in memory. Further
compression for a larger pending request does not replace that fuller cache.
Cache keys include
source content, source coverage, selected harness/model/effort/provider, and
the executable path. Changed pending text can reuse unchanged older
history, but the complete resulting prompt is always recounted. The result
includes summary notice data; the controller must display it and revalidate
its dispatch snapshot. This module does not authorize or launch the pending
task. Unknown budgets, unavailable isolation, incomplete summaries, changed
executables/models, and oversized mandatory content hold preparation.
Unsupported or unverified adapters use E-HUB-03 settings remedies; other
preparation failures use E-HUB-06.
The offered full context copy remains canonical for retrieval; summaries do
not alter the record. The browser records a notice when a turn uses a summary.

All one-turn prompts cross the Lucid-to-hcn boundary over stdin, including
ordinary task prompts. The native harness transport still belongs to hcn;
HCN selects the native prompt transport. Isolated text collection waits for process cleanup before
returning to the temporary-directory owner. Blank title validation remains
with the naming store so its repair attempt is preserved.

A managed dispatch captures context under the record append lock. Its stamp
binds the input, source range, epoch, artifact heads, and saved settings and
folder revisions. Preparation runs outside that lock. Immediately before
recording attempt-started, the writer checks that stamp under the same lock
and rechecks executor authority through the execution reducer. A change
refuses the stale dispatch without consuming an attempt. Cursor advancement
and unrelated display metadata do not invalidate prepared content. Concurrent
inputs also preserve the immutable captured range: confirmation stops at that
gap, and the following turn receives the new recorded context. Folder
availability is checked by preparation outside the append lock.

Managed preparation derives native coverage from the same locked state as
its context capture. It verifies the saved route and working folder, accounts
for the complete request, and returns summary provenance with the prepared
prompt. Unknown context or driver support records a prerequisite hold.
A native identity or resume hold can authorize explicit fresh continuation of
the same input. A refused hold write returns its issue to the owning driver.
Preparation reserves each turn ID until it settles; a repeated ID cannot
replace a working turn's offered copy. Releasing a pending preparation cancels
its accounting. Cleanup failures retain owned copies for a later cleanup
attempt and do not prevent cleanup of the other copies.

## Managed hub workers

Managed execution uses the existing driven-conversation runtime with saved
settings and the exact recorded working folder. The launch request names
an existing conversation and accepted input. Inherited harness pins do not
replace saved choices. Contenders attempt the executor lease without waiting;
a loser exits before opening a harness.

Preparation counts the complete offered context before recording an attempt.
The attempt retains its input identity, selected route, native session intent,
and offered range. Successful settlement confirms coverage only from the
recorded terminal acknowledgement. A lost process leaves an uncertain attempt;
reconciliation cannot dispatch it again without explicit fresh authorization.
An explicit session send refusal is evidence that dispatch did not occur.
A closed pipe or unknown disposition is not that evidence.

Both headless profiles exit after draining work and a short idle interval.
Preparation counts as active work. Cleanup finishes before the executor lease
is released. A persistent session remains available during that interval. Worker
shutdown does not cancel or remove accepted input from the record.

A compatible source adopts never-applied legacy queued inputs with a durable
`legacy-adopted` execution fact under the executor lease. It preserves their
accepted IDs and sequence numbers. Applied legacy inputs cannot be adopted.
A completed resumed turn reporting a different native identity leaves coverage
unconfirmed and continues; the next turn receives the missing context.
Startup lock contention leaves intent eligible. Other pre-start installation
failures offer Retry after repair without creating another accepted input.
