# Artifacts, annotations, and attachments

A conversation holds one artifact. Its ID is chosen on the first accepted
emission and stays stable; its title may change. Another document belongs
in another conversation. An artifact list, a second document pane, and
retiring an artifact are outside the product's current scope.

## Emission and immutable versions

The headless session receives the artifact preamble when opened. A headless
turn receives it every turn. Comparison delivery through interactive hooks
includes emission teaching; ordinary interactive inputs retain their existing
hook behavior.

An emission is a fenced block tagged `lucid-artifact`. Its first line is a
JSON header with `id`, `replaces`, and `contentType`; the rest is the document.
`form` is optional and defaults to `whole`. lucid assigns the version,
author, and hash. A revision must name the current version in `replaces`.
Malformed blocks are refused with a reason without dropping the message.
Multiple blocks are evaluated in message order.

For a new record, the first whole emission creates version 1. For compatibility,
an unknown ID with a non-null `replaces` also starts at version 1 when no
artifact is held. A second ID is refused as `E-ART-09`, naming the held ID.
Identity admission precedes size and patch work, after header validation.

Older records containing multiple artifacts remain readable. Revisions to
an ID already held there are accepted; another ID is refused. The browser
shows one artifact, without restoring the removed list or second pane.
IDs are index keys, never filesystem path components. Renaming changes only
the title, not the ID, versions, or annotation addresses. Titles are bounded
at 200 UTF-16 code units, contain no control characters, and render as text.
Malformed metadata does not create artifacts or make the record unreadable.

The hub uses the same artifact title (or artifact ID until renamed) as the
document header. Its rename control updates that document name through the
same metadata endpoint. A conversation without an artifact uses its saved
or generated conversation title and retains conversation renaming. Listing
does not copy artifact names into conversation metadata or generate titles.

Every accepted version is a full immutable document in the log. Human saves
and agent emissions share append ordering. The artifact size policy is
`ARTIFACT_BYTES_MAX = 1_000_000`; it is independent of the protocol's
`TEXT_MAX` even though their current values match. The implementation bounds
artifact strings by string length; attachment storage uses byte lengths.
Do not silently change this wire compatibility by conflating the measures.

## Link navigation and validation

Local `#section` links stay inside the artifact and use native browser scrolling.
They cannot navigate the frame to the surrounding Lucid page. Web links open a
new tab with no opener or referrer. Reader and saved-version inspection share
this behavior, including for historical versions and dynamically inserted links.
Runtime link attributes are removed from human-save snapshots so authored bytes
retain standalone navigation. Text selection and annotation gestures still work.

Every new agent version passes link admission before it is stored. The durable
writer checks the final HTML, including patch results and standalone writes.
Callers must await `writeArtifact`. Local fragments must resolve to exactly one
ID or named anchor; empty fragments and the browser's top fallback are accepted.
Web destinations must be credential-free absolute HTTP(S) URLs. Mail and phone
links are allowed without an HTTP check. Relative and other schemes are refused.
Only static `a[href]` and `area[href]` elements outside inert templates are
validated. Script-generated links, asset URLs, and remote fragment targets are
outside admission. Dynamic web links still receive the new-tab behavior.

Admission sends unauthenticated GET requests to public network destinations,
follows at most five redirects, and accepts only a final 2xx response. Each hop
resolves and checks its addresses, then connects directly to a checked address
with the original TLS hostname. Private and special networks, credentials,
proxy routing, and invalid TLS are excluded. Response bodies are not downloaded;
headers are bounded at 16 KiB. This requests each unique page even if several
links refer to different sections on it.

The limits are 100 distinct pages, four concurrent probes, ten seconds per page,
and thirty seconds total. Missing sections and 404/410 responses are refused;
blocked sites, offline checks, timeouts, and other uncertain outcomes are also
refused with a correction message. No new version is stored. Results are selected
in document order, independent of request completion order. Validation is
mandatory and deterministic as policy; network availability can change later.

Checks hold no append lock. A human save during validation wins the existing
version conflict check, and the next agent turn receives the current bytes.
Stopping the headless source or closing its writer cancels pending admission.
Human saves, restores, and historical reads do not trigger network admission.

## Patch revisions

A patch uses `form: "patch"` and a JSON body containing an `edits` array.
Each edit has only `find` and `replace`. `find` is nonempty, literal text that
must occur exactly once in the version named by `replaces`. `replace` is a
string and may be empty. Unknown edit fields are refused.

Resolve all anchors against the original base before applying any edits.
Overlapping matches are refused; an edit cannot target text another edit
introduces. The result is all-or-nothing and is stored as a full document,
never as a patch. The whole form remains valid for every revision.

A patch cannot create an artifact or revise a stale base. A stale-base refusal
makes the current bytes available to the agent for recovery, including when
the agent authored them. Multiple blocks in one message can revise the
result of an earlier block. An unreadable base is `E-PATCH-09`, never an
empty document to patch.

Bounds are 50 edits, 4,096 characters per find, 65,536 per replacement, and
at most the artifact bound across replacements and in the final result.
Refusal excerpts are bounded so an invalid patch cannot inflate the next
prompt without limit. See [patch policy and parser](../src/protocol/patch.ts)
and [patch tests](../test/protocol/patch.test.ts).

## Chat references to artifact locations

When an agent reply refers to a specific location in the current artifact,
it quotes the passage's exact words in a fenced `lucid-references` block
naming the artifact, its current version, and a short label per quote. The
log keeps the raw block; the view strips it and leaves each label bracketed
inline so the sentence still reads. The browser resolves each quote against
the version on screen - verbatim first, approximately when reworded - and
renders a link only where the quote matches. Clicking travels to that block
through the same rule as a note card: on screen lights in place, off screen
docks a travel offer, lost or absent stays prose. Only references naming the
version on screen are resolved; an unmatched quote renders as the prose the
agent wrote, never a guess dressed as a fact. Bounds are 20 references per
message and 2,000 characters per quote. See
[chat references](../src/protocol/chat-references.ts) and
[chat reference tests](../test/protocol/chat-references.test.ts).

## Reading, saving, and restoring

`/c/:conversationId/:artifactId/:version` addresses a version. Omitting the
version follows the newest version; omitting the artifact selects the
record's default artifact. Artifact IDs are percent-encoded path segments
and validated as artifact fields, not narrowed to conversation-ID syntax.

An older version is read-only. Viewing it does not move pending notes to a
new target or discard queued work. A new version cannot replace a document
with unsaved edits or pending annotations. Following can resume once that
work is resolved.

Reloading restores the artifact's reading position in the same browser tab.
The browser stores a block and its viewport offset per conversation, artifact,
and version. Restoration waits for the document's images and fonts to load.
Positions from other versions are not applied on reload. If browser storage
is unavailable, reading remains usable without reload restoration.

A save records the document and control values, the human author, and the
version it was based on. A save from version 4 arriving after version 5 is
accepted as a new version, with `basedOn` and `supersededSince` explaining
the order. lucid does not merge the documents. Saving is not an input and
starts no turn; the next input supplies the saved state to the agent.

Restore requires confirmation and appends a new human version containing
the chosen version's bytes and controls. It records its ancestry and never
rewrites or removes history. Comparison reads two stored versions inside the
artifact area. Opening it creates no input or version.

## Content comparison

Compare with captures an earlier version and the latest reviewed version.
The pair stays fixed until explicit Review latest or Close. New versions
show a stale notice. Entry and navigation preserve unsaved edits, ordinary
notes, comparison drafts, and unresolved sends. Closing returns to the
reviewed document; following resumes once pending work is resolved.

The application extracts saved HTML as inert data with parse5. Headings,
paragraphs, list items, quotations, captions, and preformatted text appear
once in source reading order. Prose matching ignores whitespace reflow;
preformatted text and captured quotes preserve whitespace. Element IDs come
from the reader's body order before filtering, scoped to version and hash.
Presentation similarity never changes a note's source address. Ambiguous
matches remain separate removals and additions.

Block and word alignment each check the four-million-cell limit before
allocating. Coarse comparison preserves both texts and labels the limit.
Tables, images, controls, scripts, and other unsupported content receive
explicit coverage notices. Equal supported text alone does not establish
equal saved content. Equal retained source, after instrumentation removal
and line-ending normalization, yields no saved-content changes. Unextractable
content produces an unsupported result. External resource bytes are outside
comparison. Either original stays inspectable in the existing sandbox.

Selecting a passage or words opens one note box below that source. Send
creates one input and one transcript note; source markers link to that note.
The conversation stays separate. A source that leaves the pair after Review
latest keeps its original excerpt and editor above the passage rows. Explicit
review restores editor focus and selection; automatic arrival does not.

Comparison captures saved source text. Ordinary annotations still capture
the current human-edited text. Each fresh comparison send checks this page's
ordinary queue for the same conversation, artifact, and source version.
Resolve that queue at its original version; neither queue is flushed or
retargeted. Other queues remain unchanged. Reconciliation of an unresolved
request retains its original identity and bypasses this fresh-send check.

### Historical source and current revision

The existing annotation batch carries one note. Batch `version` is the
immutable source version. Its additive `comparison` object carries
`earlierVersion`, `reviewedVersion`, and `reviewedHash`. Every spot carries
`sourceVersion` and `sourceHash` plus its original ID, selectors, quote,
snippet, and author. All spots belong to the same saved source. Attachments
retain their ordinary meanings. A source retained after explicit review may
sit outside the displayed pair.

The shared append transaction validates source bytes, hashes, exact addresses,
and metadata. Invalid known fields return `E-COMP-03`. A fresh input whose
reviewed version/hash is no longer current returns `E-COMP-02` without an
append. Accepted identity reconciliation precedes that check. Source-frame
admission uses the same guard. Stored unusable extensions retain valid legacy
text and quotes while disabling comparison navigation; unknown fields remain
tolerated.

After acceptance, historical references stay in the transcript across reload.
They do not become ordinary orphans or acquire guessed current anchors. A
marker resolves only at its exact saved source; absent sources retain an
inspection link. At dispatch the [driver](drivers.md#comparison-delivery)
supplies the complete current document and names it as the sole revision
base. A restoration request produces a new immutable revision through the
ordinary emission guard. It does not reverse a patch or roll back unrelated
current content.

## Annotations and anchoring

The current document opens in Edit. Holding Option/Alt temporarily enters
Annotate; Option+Command-click adds or removes a spot (Alt+Control on keyboards
without Command). Releasing the keys returns to Edit while preserving selected
spots, the note draft, and attached files. The note box takes typing focus after
release, so holding the keys across successive selections keeps focus in the
document. A selection gesture finishes in the mode in which it started.
Read-only versions stay read-only. Mode changes do not save or send anything.

Touch devices expose Annotate and Done annotating. In this latched mode, taps
add or remove spots. Returning to Edit keeps the open note. The desktop mode
toggle and Alt+Backspace toggle are removed.

Every note box has a drag handle. Its moved position lasts for that note,
survives additional selections and document scrolling, and stays inside the
viewport. Arrow keys on the handle move it; Home returns it beside the selection.
A new note starts beside its selection. The attached arrow shares the box's
fill and border; it is hidden after manual movement. Placeholder text is subdued.

Links with an `href` navigate in both document modes. They show a pointer cursor
and no annotation hover outline, including over child labels and icons. A direct
click does not select the link for a note. Text selection across a link remains
available; ending that drag does not also follow the link. Other controls retain
their existing mode behavior. The sandbox permits new tabs while keeping the
artifact outside Lucid's origin; see [the authority boundary](adr/0008-browser-and-agent-content-have-separate-authority.md).

A note carries one or more spots, the text the person saw, and authorship.
A spot may be a whole element or only the words selected. Capture the current
human-edited text, not a stale pre-edit snippet. One batch carries notes in a
`lucid-annotations` fence in one input. It identifies the artifact and version
being discussed. The agent decides where its revision belongs.

The local note queue is bounded at 20 notes. Refusing another note must keep
the existing queue and the person's draft. Browser navigation must not silently
discard pending edits or notes. Notes render at their place in the conversation;
annotations on an old version remain associated with that version.

Anchoring tries quote, position, then path. Quote matching uses
`dom-anchor-text-quote`. A spot that cannot be resolved remains an orphan
with its note, original version, and snippet intact. Do not attach it to an
unrelated replacement merely because a path still exists.

## Attachments as context

Attachments are input context, not artifacts. Store their bytes inside the
record at `files/<lowercase sha256>` and append metadata, not bytes, to the
log. Deduplicate by content hash. The durable blob travels with its record.
A file can be at most 25,000,000 bytes. There is no per-record total quota or
automatic blob garbage collection contract.

Text detection uses the entire byte stream: valid UTF-8, no forbidden control
bytes or DEL, with tab, newline, and carriage return allowed. Do not trust the
claimed media type or filename extension to decide whether to inline content.
Inline only when the whole resulting input fits `TEXT_MAX`; otherwise name
a temporary context copy outside the record. Binary files use that copy too.
Copies are private to the user, never paths into any record, and are cleaned
up by the conversation lifecycle. A missing note attachment is identified
in the managed offer. A missing or changed chat file holds the turn until
the original bytes are restored and the turn is retried. To restore a file,
attach the original again in the same conversation. Once the upload finishes,
remove it from the draft and retry the held turn. You do not need to send
the message again.

In a managed conversation, type a message, attach or paste files and press
Enter once uploads finish. A message can include up to 16 files. Picking the
same bytes twice adds one file. Files with the same name but different bytes
stay separate. Removing a file leaves its stored copy in the record and
excludes it from the draft. A failed upload blocks sending until dismissed.

Current native listeners and older text-only sessions cannot receive chat
files. Lucid refuses the send and keeps the draft editable. Remove the files
to send text or use a managed conversation. If the conversation becomes
native after acceptance, delivery waits for a transport with file access.
A sent chip means the file belongs to that message. It does not confirm
that an agent opened the file.

**Compatibility.** Open records that contain file messages with a build that
supports managed input payload version 2. Older readers, including 0.8.1,
report the entire record as unreadable. Existing text and annotation records
remain readable without migration.

An annotation's files belong on the note they support, inside the same
annotation fence. Attachment metadata includes hash, byte count, content type,
and name; an offered path is present only when named rather than inlined.
Stored annotation decoders ignore unknown fields so older readers can still
read newer batches. This differs from executable patch edits, whose unknown
fields are refused.

## Browser boundary

The server binds to `127.0.0.1:17454`. API requests require its in-memory
session token in `x-lucid-token`. Reject unexpected origins; do not use a
cookie or query token. The attach secret never reaches the browser. A server
restart invalidates old pages' tokens; the page reports refusal and requires
a reload instead of retrying indefinitely.

### Repeat-safe browser input

The browser input endpoint accepts an optional client-generated `id` with
`text`, and fixes delivery mode to `queue`. A request without an ID still
receives a server-generated identity. Under the append lock, an identical
accepted identity and payload returns the original receipt before fresh
admission checks; it does not append or deliver another input. An accepted
identity with different text returns `E-COMP-06`. Receipt lookup uses the
accepted transcript, including applied inputs, rather than raw attempted
entries. Source-protocol `input-id-reused` semantics remain unchanged.
One-note annotation receipts include `noteIndex: 0` alongside `inputId`.

A file message uses `{id, chat: {text, files}}`. Each reference carries
`hash`, `bytes`, `name` and `contentType`. The text stays verbatim. A reference
change, including reordering or omission, conflicts with the accepted ID.
The browser stores the exact request in the same tab before sending.
Retry after reload uses the original ID and body. A refusal restores the text
and file references for editing. If an old server refuses a first send,
upgrade the server before trying again. For an unconfirmed earlier send,
use the upgraded server to check the original receipt.

Before sending a comparison note, the controller writes and reads back its
versioned request identity and exact body in per-tab session storage. It
keeps one unresolved request per conversation. Storage failure reports local
`E-COMP-08` and makes no first network attempt. Uncertain results and 401
retain the request unchanged; reload obtains the new page token and shows
explicit Retry. Mounting or reloading never sends. Retry applies only to
the open conversation and keeps the same identity and body.

Known acceptance clears the entry. Explicit admission refusal returns the
original note and source payload for editing before another send. Cleanup
failure keeps the known outcome visible and blocks a new comparison send.
Malformed entries remain inert, readable where possible, and explicitly
discardable; discarding local recovery data does not cancel accepted input
or submit a replacement. Tokens, secrets, full document snapshots, and
attachment blob stores are excluded from this storage. Tab closure, cleared
storage, and changed origin are outside this recovery guarantee.

### Artifact isolation

Agent documents run in a sandboxed iframe without `allow-same-origin`.
The parent does not read its DOM. Messages must come from that exact frame
window and pass shape, render-ID, and control validation. The frame has an
opaque origin, so an origin check alone does not authenticate its messages.
Strip lucid's instrumentation from saved documents and from agent context.
Artifact serving reads stored bytes per request rather than caching documents.

## Document width

An HTML artifact can declare `<meta name="lucid-width" content="72rem">` in
its head. The first matching element supplies the displayed version's preferred
maximum frame width. Accepted values are `full`, or a positive finite decimal
with lowercase `px`, `rem`, or `%`. Limits are 10000px, 625rem, and 100%.
Surrounding whitespace is ignored. Missing or invalid metadata uses full width.
Percentages refer to the available document pane after gutters; rem refers to
the viewer root font size. Parsing creates no browser nodes or resource requests.

The Width tab at the document’s top center overrides the author with a reader
percentage. Narrow selects 55%, Reading 75%, and Full 100%. Default removes
that override. The effective frame width is clamped
between the smaller of 320px and available space, and all available space. The
slider reflects actual rendered width with a dynamic minimum and one live
percentage readout. Pane resizing does not overwrite the requested preference.
The browser remembers overrides per conversationId and artifactId across versions.
Unavailable or full local storage leaves the current view usable in memory.

Width adjustments remain available during unsaved edits and read-only viewing.
They create no version or agent turn and do not remount the artifact. Text-range
marks and note anchors follow reflow. Comparison columns ignore these width
preferences. Authored internal layout constraints remain the artifact's own.

## Verification

[Artifact emission](../test/protocol/artifacts-emission.test.ts),
[artifact form](../test/protocol/artifact-form.test.ts), and
[store artifacts](../test/store/artifacts.test.ts) cover admission and versioning.
[Version state](../test/server/version-state.test.ts),
[restore](../test/server/restore.test.ts),
[route](../test/server/route.test.ts), and
[line diff](../test/server/line-diff.test.ts) cover history.
[Anchoring](../test/server/anchor.test.ts),
[frame source](../test/server/frame-source.test.ts),
[attachments](../test/server/attachments.test.ts), and
[annotation compatibility](../test/protocol/annotation-files.test.ts) cover
the browser and input boundaries.
[Input recovery](../test/server/input-recovery.test.ts) covers real HTTP
receipts, browser session storage, restart and reload reconciliation, and
the recovery controls.
[Content comparison](../test/server/content-comparison.test.ts),
[comparison entry](../test/server/comparison-view.test.tsx),
[transcript replay](../test/server/transcript-runtime.test.tsx), and
[comparison delivery](../test/modes/comparison-delivery.test.ts) cover source
identity, retained drafts, admission, bounded holds, and current revisions.
[Artifact width](../test/server/artifact-width.test.ts) covers metadata parsing,
validation, precedence, layout bounds, and preference isolation and failure.
Rendered checks cover reader controls, frame continuity, range marks and note
anchors after resize, and contrast during selection and edit focus in both themes.

## Application and artifact appearance

The browser owns one theme preference: System (the default), Light, or Dark.
The upper-right moon/sun button selects the opposite resolved appearance and
saves an override. The composer Settings exposes Appearance and Follow system
alongside driver settings. The moon/sun button works on the hub and reading
view, with chat hidden or visible, and without a driver. Appearance applies
immediately, separately from Save settings.

When the displayed version declares a fixed `light` or `dark` theme, or is
unmanaged, the button cannot change the document. Its tooltip, on hover and
keyboard focus, says so and names the document's theme. While the document's
appearance differs from Lucid's, a note button beside it says "Page is dark
only", "Page is light only" or "Page follows system (light|dark)", and
pressing or tapping it opens the same explanation, so touch screens, where
tooltips do not open, get it too. Below 640 pixels the note keeps only its
info icon.

The preference is the literal `system`, `light`, or `dark` under
`localStorage` key `lucid.theme.v1`. Missing or invalid values mean System.
System follows the browser's dark preference, falling back to light when that
signal is unavailable. An explicit override ignores subsequent system changes.
Same-origin tabs reread the latest preference on storage updates, removal, or
clear; restored pages refresh it. Storage failure leaves the current-page
choice usable and reports that it could not be saved. Persistence is scoped
to one browser profile and origin, including port; clearing storage or closing
a private session can reset it. No preference is written to a record or server.

A stored HTML version can opt into a frame policy with a direct head element:

```html
<meta name="lucid-theme" content="adaptive">
<meta name="color-scheme" content="light dark">
```

The first matching head declaration wins. Trim ASCII whitespace and accept
only lowercase `adaptive`, `light`, and `dark`. Unknown, missing, empty, or
invalid-first declarations are unmanaged; later duplicates and body metadata
are ignored. Parsing is inert and never infers support from colors, styles,
or prose. A standard `color-scheme` declaration alone does not opt into Lucid
synchronization. The policy belongs to the version being viewed.

The publish path refuses unmanaged documents at creation unless the request
carries `"theme": "unmanaged"`. Both `lucid artifact publish` and
`lucid handoff` enforce this with `--allow-unmanaged` supplying the marker
from the terminal. The marker covers one request; it is never stored. A
refusal names the fix and stores nothing, so correcting the bytes or adding
the marker and resubmitting starts clean.

| Declaration | Embedding frame scheme |
|---|---|
| `adaptive` | Application's resolved light or dark |
| `light` | Light |
| `dark` | Dark |
| Unmanaged | System preference, through `light dark` |

Reading and saved-version inspection use the same policy. Unmanaged inspection
now follows the system; it previously inherited the light application scheme.
That can change an older document's inspection appearance on a dark system.
Hardcoded colors remain authored. Fixed-theme documents pair their declaration
with matching standard browser metadata and complete foreground/background pairs.

The embedding iframe supplies a `Canvas` background for unstyled documents.
Instrumentation leaves the document root background untouched so the browser can
propagate an authored body background across the canvas, including outside a
width-limited body. If the frame and document use different color schemes, the
browser supplies an opaque canvas in the document's scheme. Reader and saved-version
inspection use the same backing; no background is added to saved artifact bytes.

The browser carries the embedding scheme across the existing sandbox into
`prefers-color-scheme`. No new theme messages, parent storage access, or
sandbox permissions are involved. Switching updates the embedding element
without replacing its document. Lucid's namespaced annotation controls follow
the frame query, including for fixed themes. For unmanaged documents that query
is a system preference, not a claim about the authored background.

Adaptive documents provide both palettes through static media rules and
semantic custom properties. Cover text, backgrounds, borders, links, controls,
focus, diagrams, and chart labels. DOM/SVG graphics keep serialized markup
unchanged on theme switches: for example, keep `fill="var(--chart-ink)"`
constant and change the custom property through media rules. Canvas/WebGL may
repaint transient drawing state while retaining markup, input, and interaction
state. Provide an adjacent accessible explanation for such graphics.

Theme-only switching preserves scroll, focus, selection, values, pending notes,
document mode, unsaved edits, and comparison recovery. Compliant adaptive
snapshots are identical across appearances when content/input are unchanged
and repaint is complete. Human saves retain authored metadata and both palettes,
exclude injected annotation code, and do not store the reader's override.
If an authored script rewrites SVG attributes or other serialized markup,
normal save semantics retain those changes; Lucid does not guess original
values to restore. That document fails adaptive authoring verification but
still renders and saves normally.

For a new reading artifact, follow the [design guidance](../skills/lucid-design/SKILL.md),
including its adaptive mechanics. Standalone adaptive HTML
follows the browser preference. Verify both appearances and save/reopen behavior;
a metadata declaration is an author claim, not evidence of correct styling.
