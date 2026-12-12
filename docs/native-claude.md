# Native Claude Code conversations

Publish an artifact from an existing Claude Code CLI session and receive
browser feedback in that same session. The publication request, offer format,
receipt and response rules are the ones in
[Native Codex authoring](native-codex.md#author-and-revise). This page covers
what differs in Claude Code. Terminal reconnect and automatic headless
continuation are verified for Codex CLI only.

## Set up hooks

Run `lucid connection setup --interface claude-cli --settings-file FILE [--json]`
against the Claude Code settings file that should hold the hooks: usually
`~/.claude/settings.json`, or a project's `.claude/settings.json`. Setup
refuses a deployed symlink; use its managed source file. It preserves other
settings and hooks, creates a missing file, and makes no changes when its
handlers already match. A changed or duplicate Lucid handler is a refusal.

Setup installs four handlers, each running the configured Lucid executable
with its record root:

| Event | Deadline | Purpose |
| --- | --- | --- |
| `SessionStart` | 60 s | Registers the session ID, folder and `claude` process |
| `UserPromptSubmit` | 10 s | Ends listening when a new prompt arrives |
| `Stop` | 60 s | Waits up to 45 seconds for saved feedback and delivers it |
| `PostToolUse` on `Bash` | 30 s | Records Lucid commands the main conversation ran |

Claude Code holds back hooks until the project folder's workspace trust is
accepted. A new session, or `/clear` in an open one, runs SessionStart and
registers it. Setup alone does not mean the session is listening. See
[Claude Code hooks](https://code.claude.com/docs/en/hooks).

When SessionStart cannot register the session - for example when no Node
is found to run the harness inspection - the hook exits 0 and shows a
`systemMessage` in the session naming the cause, and records a private
failure note under the record root. Ordinary turns stay silent. A later
`artifact publish` from that session reports `registration-failed` with the
recorded cause and recovery advice, so the record stays retryable: fix the
named problem (Node can be set with `node_path` in the Lucid configuration
file or `LUCID_NODE`), then start a new session or run `/clear` so the
session registers, and publish again.

## Why commands finish in a hook

Claude Code runs a subagent's Bash commands with the parent's session ID
and process, so a Lucid command cannot prove which conversation ran it.
The hook callbacks can: Claude Code marks a subagent's callback with
`agent_id`.

So in Claude Code, `artifact publish`, `connection resume-listen`,
`connection receipt` and `connection respond` save a request and print a
`lucid-claude-proposal:` line. Nothing in the conversation record changes
yet, except that publish writes the document. When the Bash call finishes,
the `PostToolUse` hook records the request, but only for a main-conversation
call in the registered session. It reports the result to the model after
the tool output.

- Run each command in its own foreground Bash call. A background command
  finishes after its callback, so its request is never recorded.
- A subagent's request is refused and cannot be recorded later.
- A request expires after 10 minutes and is recorded at most once.
- `connection cancel-input` and `connection status` run directly.

## Listening

After publication, the hook result confirms the connection. Then run
`lucid connection resume-listen CONVERSATION --json`, let that Bash call
finish, and end the turn. Stop waits up to 45 seconds without a model
request and continues the turn with the feedback. After the response is
recorded, the next Stop listens again.

Listening ends and needs another `resume-listen` when:

- the wait expires;
- the person presses Escape during the wait (Claude Code stops the hook);
- any new prompt arrives, including a background task notification;
- Lucid reaches Claude Code's consecutive Stop hook limit
  (`CLAUDE_CODE_STOP_HOOK_BLOCK_CAP`, default 8). Lucid stops before the
  limit, because Claude Code would not deliver an offer past it, and shows a
  notice.

A Stop continuation holds at most 19,900 encoded bytes. When the
conversation history, current documents and feedback fit, they arrive in
the continuation itself. When they do not, Lucid writes the complete
context to a private copy and the continuation carries the feedback text
and a `lucid context` command. The session reads the copy in 24,000-byte
slices, following `nextOffset` until `done` is true. A slice that size
reaches the model intact; Claude Code replaces Bash output above its
`BASH_MAX_OUTPUT_LENGTH` (30,000 by default) with a preview, so a lower
setting lowers the slice.

Lucid refuses an answer or question with `context-unread` until the copy
has been read in order to its end, and with `context-missing` when the copy
is gone. A refusal or failure response is always recorded. The copy is
removed when the response is recorded.

Lucid’s Claude Code listener cannot deliver attached files. Lucid refuses new chat
messages with files while the conversation requires this connection.
The browser keeps the draft. Remove the files to send text alone, or use
a managed conversation to send the files.

Feedback stays saved and held when its own text exceeds the limit, or when
the conversation already includes attached files. If a listen ends with feedback
held, the Stop hook shows why in the terminal. An offer the session
received but never answered blocks later delivery for that conversation
until the same session records a response.

If the Claude Code session is closed, resume it in its working folder with
`claude --resume SESSION_ID`, then run `resume-listen` in it. The browser
shows these instructions for a closed Claude Code connection.
