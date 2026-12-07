# HCN operation feedback

HCN owns compatibility with the harness executable it runs. Lucid consumes
HCN's operation results. It does not probe HCN's version, compare package
or executable versions, classify them as old or unverified, or recommend
package updates. The dependency pin is a build input only.

## Operation authority

The harness boundary resolves HCN once per process and invokes that path.
A package-local HCN is found through its package manifest, never through
`node_modules/.bin/hcn`, and is launched through a Node interpreter Lucid
chooses (see `node_path` in [drivers.md](drivers.md)). Resolution retains
the executable path, lookup source, lookup folder and, for a package-local
HCN, the interpreter path and its source for failure details. An
interpreter problem never stops startup: it is listed in the runtime
diagnostics and raised by the first HCN launch. Startup does not launch a version probe. A missing
executable or failed operation is reported when inspection or execution
encounters it, while conversation reads remain available.

HCN supplies the model vocabulary, session capabilities, native resume
status, and context accounting result. Lucid uses these results without
version comparisons. Fresh work does not require native resume support.
A supported resume remains supported regardless of extra version metadata.
An unavailable resume or accounting result retains its operation-specific
handling. Response shape, output limits, process cleanup, model and path
identity, native session identity, and executor ownership remain checked.

Claude headless turns can delegate context handling when HCN declares
`native-session-auto-compaction` for exactly that mode and the locked capture
has no history to transfer. Imported or unconfirmed history retains accounting
and bounded preparation. HCN resume support describes an invocation, not saved
session existence. Native failures remain authoritative and retain the input
and existing recovery actions. See [Context preparation](drivers.md) for the
history boundary and full-session limitation.

Opening a saved selection does not start a version-only preview. Settings
validation can inspect HCN's vocabulary and invocation. Managed workers
inspect the requested operation, and recovery retains its separate 1500 ms
cache and existing actions. Neither path makes version-policy decisions.

## API and presentation

Defaults and conversation responses retain a `compatibility` list for
operation failures. New diagnostics have format discriminator `v: 1` and
codes `inspection-unavailable`, `selection-unsupported`,
`hcn-interpreter-missing`, `hcn-interpreter-invalid` or `hcn-launch-failed`.
They contain:

- the affected operation, origin, observation time, scope, and severity;
- a safe message and advice to check the operation and settings and retry;
- HCN executable path, lookup source, and lookup folder;
- for a package-local HCN, the interpreter path and whether it came from
  `LUCID_NODE`, `node_path` or PATH (shown as "Node interpreter");
- optional harness name and executable path.

There are no detected, pinned, minimum, or verified-version fields. The
notice region stays outside the collapsible chat panel. Its accessible
installation disclosure shows observation time and executable resolution.
A polite live region announces each operation diagnostic once per document
lifetime; identity includes code, severity, origin, selection, operation,
and remaining executable details, excluding timestamps. There are no package
repair buttons or automatic retries. An older open client needs a page reload
after changing the server's client bundle.

Structured HCN refusals keep their issue codes. An HCN that never started
is `hcn-launch-failed`: the supervisor forwards a spawn errno to its parent
over its IPC channel, and a process that exits nonzero before writing any
stdout line counts too. This holds for inspection, capabilities, turns,
native approval turns, session opens and context accounting, but never for
a run Lucid stopped itself, and a live model list still degrades to none.
The detail is Lucid's own fact: the path and errno, or the exit code. Other
unstructured process failures receive a generic operation explanation; raw stderr, configuration contents,
and native session IDs are not diagnostic details. Text is bounded and
stripped of terminal controls. The existing same-origin and token boundary
protects the API.

## Historical records

Records and recorded fixtures are never rewritten. Diagnostics without the
new format discriminator are ignored by presentation. Historical driver
holds, HCN refusals, and E-HUB-03/E-HUB-05 failures get neutral failure text
when old operation details are unavailable. They retain their saved state
and recovery actions. Replaying a record does not restore version warnings
or update advice. Ordinary user and assistant message text is unchanged.
