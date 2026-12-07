# Record, protocol, and lifecycle

lucid owns a durable conversation. A driver owns its participation in that
conversation. The browser server and other writers may append human input
without becoming drivers. See the [source protocol](skill-chat-substrate.md)
for frame shapes and refusal behavior.

## Record and ownership

A record contains `log.ndjson`, `meta.json`, the attach `secret`, an optional
`driver.json`, attachment blobs in `files/`, and delivery state. Copy durable
state and blobs together when moving a record; do not copy runtime locks.
The log records what happened. Driver preference is replaceable state beside
it, and blobs are addressed by content hash rather than embedded in log lines.

Two kernel locks have separate jobs:

- The append lock serializes one read/reduce/append transaction.
- The presence lock lasts for a source's participation and elects the one
  executor allowed to dispatch effects. Process death releases it.

Epoch fencing and time-bounded leases are protocol checks in addition to
these locks. A stale source cannot write after takeover. A headless attach
cannot steal from a human process whose presence is still corroborated.
The record secret is created with mode 0600; local filesystem access is the
attach authorization boundary. An identity stamp is not authentication.

## Conversation discovery

The terminal and browser use the same record-root resolver: an explicit root,
then LUCID_ROOT, then the XDG user configuration, then ~/.lucid/records.
A custom root replaces the default. A running server keeps its resolved root;
configuration changes cannot retarget it.

The saved metadata identity selects a record, including after its directory
is renamed. Unknown and duplicate identities are refused by existing-record
operations; send, watch, and browser writes cannot create a replacement.
Explicit terminal creation publishes metadata and its known folder association
with the record's atomic rename. Dot-prefixed staging directories stay hidden.

Hub creation holds a root allocation lock while it checks all metadata for
the client creation ID. The stored receipt contains the normalized original
request, before defaults. Matching retries return the same identity even if
defaults changed. Different requests sharing an ID are refused. Metadata,
initial settings, log, and secret publish together through the staging rename;
files and directories are synced before success. An unreadable receipt lookup
refuses allocation because creating another identity could duplicate a prior
request. This does not hide healthy records from listing.

The hub rebuilds discovery from records at startup, on filesystem hints,
every five seconds while the server runs, and when the browser loads,
returns to focus, or refreshes. Pages use opaque identity cursors. Individual
record errors remain visible beside valid records; an unreadable root is an
error. Listing never writes metadata or starts a harness.

Projects are resolved absolute paths: the nearest repository root, or the
starting folder when there is no repository. Nested repositories and worktrees
have their own roots. Metadata retains the exact working directory separately.
Legacy records and conversations created without a project folder appear under
No project. Browser creation accepts an omitted, null, or blank working folder;
these requests normalize to the same null receipt value. Lucid creates a private
`workspace/` directory inside the staged record and syncs it before publication.
The saved `managedWorkspace: true` marker makes metadata reads resolve the
workspace relative to the actual record directory, including after a rename.
The workspace is persistent and is not a sandbox. Explicit nonblank paths are
not trimmed and retain the normal folder-association checks.

Saving an unchanged managed folder preserves its No project association.
Selecting another folder clears managed status but retains old workspace files.
A missing working folder does not
change the saved project. Before an artifact exists, display titles use saved
conversation titles of seven words or fewer, or a bounded fallback from the first prompt. An annotation-first
record uses its typed prompt or its first note. Isolated naming replaces the
fallback when generation succeeds. Locked location updates repair missing folders.

Once an artifact exists, the hub displays its title, falling back to its ID,
using the same naming rule as the document header. The hub rename control writes
artifact metadata in that state. The listing cache includes the log fingerprint,
so an emitted document or a later rename replaces the old label on refresh.
Saved conversation titles remain separate and are not overwritten by listing.

The new-conversation form uses an optional native folder picker on macOS. Its
empty state is No project folder; cancelling preserves the prior selection and
Remove clears it. The authenticated folder-picker endpoint runs a fixed native
dialog on the server's Mac, with one dialog at a time and no store lock. It
returns distinct selected and cancelled results. Native failure or timeout leaves
the form usable. Request cancellation or server shutdown terminates the chooser;
its slot remains occupied until the process exits. Unsupported hosts can still
create a managed conversation. Neither picking a folder nor creating a record
starts an agent.

Every writer checks metadata identity under the append lock before mutation.
Driver-preference replacement and attachment-file creation use that same lock.

## One fold and one append transaction

The log walker owns replay, effect collection, artifact headers, and the
last valid byte offset. Unknown source entries are carried for forward
compatibility. Recognized malformed entries are not silently reinterpreted.
A delivery cursor beyond the valid prefix is corruption, not empty work.

Every append path holds the append lock while it reads and repairs the tail,
installs folded state, reduces the new operation, writes all bytes, and
fsyncs. A failed write rolls back to the prior durable offset under that same
lock, using descriptor truncation with a path fallback. In-memory state must
not claim an append that failed. Time comes from the injected clock.

Artifact bytes stay outside reducer state. One accepted header per artifact
version indexes its offset, author, time, hash, and ancestry. Later duplicates
do not replace the first accepted version; the highest version is the head.
Oversized versions do not enter the index. The walker derives `afterSeq`
from the preceding protocol sequence for transcript placement; it does not
add a new field to persisted artifact entries.

Indexed artifact reads are lock-free. A read that needs recovery falls back
to the locked path and propagates its errors. A valid indexed GET can succeed
while another process holds the append lock. HTTP boundaries map lock timeout
to 503 with `Retry-After: 1`, and damaged folds or corruption to 409. Missing
content is 404, not a substitute for a damaged-record response.

## Driven conversation lifecycle

`openDrivenConversation` owns opening, the executor lease, following the log,
dispatch, driver changes, rendering snapshots, and shutdown for both chat and
run. Callers use that lifecycle instead of assembling their own follower or
cleanup sequence. Artifact hosting is a required capability at this seam.

The driver follows durable appends while idle as well as during turns. File
notifications are hints; polling also checks for work. An immediate local
callback and the follower share dispatch deduplication. The delivery cursor
advances after dispatch, never before it. This is durable at-least-once
recovery: input IDs and epoch checks provide idempotence, not a claim that
an external process can never see a retry after a crash.

Queue inputs wait for a turn boundary. Steer and answer inputs reach the live
turn where supported. An idle steer or answer stays with the driver in force;
only a queue-input boundary applies a changed preference. Pending credit
survives driver changes. Production drivers currently grant no droppable
credit, so the credit protocol is tested but live token deltas are not recorded.

The terminal paints cached snapshots. A failed submission keeps the draft.
Stopping releases resources even when appending a final event or closing a
harness fails. Error reporting itself must not prevent cleanup.

## Publication without a native integration

A session with no Lucid integration can still publish through
`lucid artifact publish`. The request carries the publisher's own `settings`
and `workingDirectory`, and may carry `origin` (harness and session file).
Publication records a native requirement first, so the binding is attempted
before any note can reach a fresh session.

When the binding fails with `registration-missing`, the only reason that
proves no verified registration is an ancestor of the publisher, the host
appends one more connection fact, `publication-fallback`, naming the failure
it answers. The reducer admits it only while the record is never bound, the
named failure is current, and no execution or legacy delivery is unsettled;
a repeat is a no-op and a reused ID with different content is a
`connection-conflict`. The failure and the fallback are two ordered appends;
a crash between them leaves the record held, and a repeat of the same
publication heals it.

The fallback applies only without a failure note. A session whose
SessionStart registration was attempted and failed leaves a private note
under the registry, keyed by interface and native session. A refusal-path
caller that names that session (and, when the note stores an owner, is its
ancestor) gets `registration-failed` instead: the publication records a
retryable `publication-connection-failed` that names the cause and recovery
advice, never the terminal fallback. A successful registration retires its
note, and registration operations prune notes whose owner is gone or that
are ownerless and older than a week.

The fallback is terminal. The record then runs as an ordinary managed record
on its saved driver preference: `bound` and a later
`publication-connection-failed` are refused, a later publication into the
record writes its artifact and changes no connection state, and the browser
shows no connection panel. The connection projection reports
`headless-fallback` with reason `registration-missing` and no actions, and a
label near the chat input names the harness and model that will answer. The
Settings control changes them.

A fresh headless session on a fallback record receives one reference line
pointing at `origin.sessionFile` when the publisher declared it. Lucid never
reads or sizes that file; the agent opens it only when a note needs earlier
context. The registration check walks process ancestry through processes it
cannot read fully, by parent PID only, so a root-owned ancestor such as
`/usr/bin/login` yields `registration-missing` rather than `owner-unknown`.

## Failure and vocabulary ownership

The protocol owns frame kinds, event classes, refusals, input modes, and
bounds. Import those definitions rather than copying literals into another
layer. Unknown hcn event kinds pass through the harness decoder.

Store failure has one owner at the source boundary. A busy artifact read may
produce one durable warning if that warning can be appended; the prompt then
omits the unreadable artifact state. A patch needing those bytes is refused
as `E-PATCH-09`. Failure to append stops the source and produces one sanitized
out-of-log diagnostic. It does not recursively append errors or depend on a
successful detach. Previously owed artifact bytes remain owed.

Answer demotion uses the typed error code and input ID. Only an uncoded error
may use the exact legacy prose prefix followed by a wire-valid input ID. An
unknown code does not fall back to prose matching, and non-error events never
trigger demotion.

A refused hcn child is shut down by ending input, sending TERM, escalating to
KILL after a bound, and waiting for pumps to settle. Releasing the lifecycle
must not leave the child or its output tasks running.

## Code and verification

| Contract | Source | Oracles |
|---|---|---|
| Lifecycle and dispatch | [runtime](../src/cli/runtime.ts), [delivery](../src/store/deliver.ts) | [runtime tests](../test/cli/runtime.test.ts), [live delivery](../test/live-delivery.test.ts), [cursor tests](../test/store/cursor.test.ts) |
| Fold and append | [log](../src/store/log.ts), [conversation host](../src/store/conversation-host.ts) | [store tests](../test/store/store.test.ts), [effect collection](../test/store/collect-effects.test.ts), [artifact placement](../test/store/artifact-place.test.ts) |
| Protocol ownership | [protocol](../src/protocol/index.ts) | [reducer](../test/protocol/reducer.test.ts), [events](../test/protocol/events.test.ts), [frames](../test/protocol/frames.test.ts) |
| Failure ownership | [host](../src/modes/host.ts), [server](../src/server/server.ts) | [store failures](../test/modes/store-failures.test.ts), [server seams](../test/server/seams.test.ts) |

These contracts consolidate the substrate plan and completed RFCs 02-05 and
13. Their historical labels remain in some oracle names; see the
[archive policy](README.md#historical-references).

## Conversation titles

Conversation titles are display metadata, separate from artifact titles. The
shared validator accepts one to seven Unicode word-like segments and at most
128 Unicode scalar values. A manual rename compares `titleRevision` under
the append lock. It advances the revision and wins over a late generated title.

Accepted input carries a durable naming marker. After input fsync, Lucid
writes the original prompt's fallback, its revision, and bounded naming state
to metadata. A worker can recover a missing metadata write from that marker.
Discovery leaves untouched legacy metadata alone. Valid legacy titles remain;
invalid ones display a fallback until an explicit valid rename.

The CLI wakes a detached, short-lived naming worker after submission and
settings changes, and when serving starts. One root lock limits each root to
one coordinator; it runs at most two naming jobs. A separate job lock covers
an isolated hcn turn. Naming does not take the conversation executor lease or
write assistant events. Embedded servers opt in with a worker wake callback;
the CLI owns its executable entry point. The coordinator scans on wake or
repair. A root-level fingerprint cache skips unchanged legacy logs across
worker restarts; recovery streams its marker preflight in bounded chunks.

Unresolved settings consume no attempt. hcn must accept tool-free isolation
before launch. Unsupported isolation records an unavailable reason and keeps
the fallback. A later wake rechecks availability without consuming an attempt
until isolation succeeds. Each attempt is consumed durably before launch. Only an invalid
title allows one repair; interrupted and failed attempts are not repeated.
Naming has its own temporary working folder, a bounded prompt excerpt, and
no native session resume. Attachment contents are never a naming source.

## Hub launch reconciliation

The managed launch interface lets the loopback server request an
independent per-conversation worker. HTTP acceptance persists one managed-input
envelope before requesting a launch. The server never acquires executor
ownership or drives a harness in a request handler. Startup reconciliation and
a periodic pass of at most five seconds recover a lost launch request for the
whole server lifetime, including when no browser is connected.

The worker resolves saved identity, acquires the existing executor lease, and
uses `openDrivenConversation`. A missing identity never creates a replacement.
Folder and settings holds retain a fingerprint of their material prerequisites;
the hold's own sequence number cannot make it eligible again. Correcting a
prerequisite can release existing authorization, but does not create input or
a new authorization. Context and external failures require their recorded
recovery actions. Automatic launch does not release comparison suppression.

Execution recovery is an authenticated append to the same record, keyed by
original input ID, expected attempt, and stable action ID. An identical repeat
is idempotent; a changed repeat or stale action is a conflict. Failed or uncertain
external execution requires acknowledgement of possible workspace effects and
fresh continuation with the original prompt and partial recorded context.
`lucid serve` installs this interface by default. Embedded test servers can
supply an inert launcher. The listener binds before discovery, naming, or
managed reconciliation starts, so a failed bind starts no background work.
Compiled internal commands route directly to their worker entry point.
Background workers cannot start a server or recursively launch managed work.
