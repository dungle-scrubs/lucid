import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Frame } from "../../src/protocol/index.js";
import { createConversationRecord, openConversation } from "../../src/store/store.js";
import { paint, renderLines } from "../../src/tui/render.js";
import { buildView } from "../../src/tui/view.js";
import { attach, event } from "../protocol/helpers.js";

const rig = () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-tui-"));
  const { secret } = createConversationRecord(root, "conv-1");
  const box = { now: 1_000, presence: undefined as boolean | undefined };
  const host = openConversation(join(root, "conv-1"), {
    now: () => box.now,
    presence: () => box.presence,
    executorLease: () => false,
    onRecord: () => {},
    onEffect: () => {},
  });
  return { root, secret, host, box, send: (f: Frame) => host.handleFrame(JSON.stringify(f)) };
};

describe("TUI view-model (M6.1)", () => {
  test("D-009: the view IS fold(log) - a rebuild from the reopened store's transcript is identical, no separate state", () => {
    const r = rig();
    r.send(attach({ conversationId: "conv-1", secret: r.secret }));
    r.send(event({ epoch: 1, n: 1, turnId: "t-1", event: { kind: "message", text: "hello" } }));
    r.host.enqueueInput({ id: "in-1", text: "a question", mode: "queue" });

    const live = buildView({
      transcript: r.host.transcript(),
      status: r.host.status(),
      rung: "hooks",
      draft: "typing…",
    });

    // Reopen the store and rebuild the view purely from the folded log +
    // state: byte-identical. The TUI holds no state the log does not.
    const reopened = openConversation(join(r.root, "conv-1"), {
      now: () => r.box.now,
      presence: () => r.box.presence,
      executorLease: () => false,
      onRecord: () => {},
      onEffect: () => {},
    });
    const rebuilt = buildView({
      transcript: reopened.transcript(),
      status: reopened.status(),
      rung: "hooks",
      draft: "typing…",
    });
    expect(rebuilt).toEqual(live);
  });

  test("conversation view interleaves agent output and human input in seq order with per-item disposition marks", () => {
    const r = rig();
    r.send(attach({ conversationId: "conv-1", secret: r.secret, profile: "headless-session" }));
    r.send(event({ epoch: 1, n: 1, turnId: "t-1", event: { kind: "message", text: "agent one" } }));
    r.host.enqueueInput({ id: "in-1", text: "human asks", mode: "queue" });
    r.send({ kind: "disposition", epoch: 1, inputId: "in-1", outcome: "queued" });

    const view = buildView({
      transcript: r.host.transcript(),
      status: r.host.status(),
      rung: "n/a",
      draft: "",
    });

    // Ordered by seq: agent event (seq 2) then the human input (seq 3).
    expect(view.lines.map((l) => l.kind)).toEqual(["agent", "human"]);
    expect(view.lines[0]).toMatchObject({ kind: "agent", text: "agent one" });
    // The human line carries its disposition mark (queued = accepted, held).
    expect(view.lines[1]).toMatchObject({ kind: "human", text: "human asks", mark: "»" });
  });

  test("an APPLIED human input stays in the conversation view with ✓, though the reducer trimmed it out of live state", () => {
    const r = rig();
    r.send(attach({ conversationId: "conv-1", secret: r.secret, profile: "headless-session" }));
    r.host.enqueueInput({ id: "in-1", text: "do it", mode: "queue" });
    r.send({ kind: "disposition", epoch: 1, inputId: "in-1", outcome: "applied" });
    // The reducer trimmed the applied input out of live state...
    expect(r.host.state().inputs).toEqual([]);

    // ...but the durable transcript keeps it, so the view still shows it.
    const view = buildView({
      transcript: r.host.transcript(),
      status: r.host.status(),
      rung: "n/a",
      draft: "",
    });
    const human = view.lines.find((l) => l.kind === "human");
    expect(human).toMatchObject({ text: "do it", mark: "✓" });

    // A rejected input is distinguishable from a never-dispositioned one.
    r.host.enqueueInput({ id: "in-2", text: "nope", mode: "queue" });
    r.send({ kind: "disposition", epoch: 1, inputId: "in-2", outcome: "rejected" });
    const view2 = buildView({
      transcript: r.host.transcript(),
      status: r.host.status(),
      rung: "n/a",
      draft: "",
    });
    expect(view2.lines.find((l) => l.text === "nope")).toMatchObject({ mark: "✗" });
  });

  test("an agent message carrying a chat-reference fence renders the label inline with no JSON", () => {
    const r = rig();
    r.send(attach({ conversationId: "conv-1", secret: r.secret, profile: "headless-session" }));
    r.send(
      event({
        epoch: 1,
        n: 1,
        turnId: "t-1",
        event: {
          kind: "message",
          text: `See the [Next survey section].\n\`\`\`lucid-references\n${JSON.stringify({
            artifactId: "doc-1",
            version: 2,
            refs: [{ quote: "Next survey", label: "Next survey section" }],
          })}\n\`\`\``,
        },
      }),
    );
    const view = buildView({
      transcript: r.host.transcript(),
      status: r.host.status(),
      rung: "n/a",
      draft: "",
    });
    const line = view.lines.find((l) => l.kind === "agent");
    expect(line?.text).toContain("See the [Next survey section].");
    expect(line?.text).not.toContain("lucid-references");
    expect(line?.text).not.toContain('Next survey",');
  });

  test("a turn's token deltas collapse once its message arrives - the text renders once, never token + message both", () => {
    const r = rig();
    r.send(attach({ conversationId: "conv-1", secret: r.secret, profile: "headless-session" }));
    r.host.grantCredit(10);
    r.send(event({ epoch: 1, n: 1, turnId: "t-1", event: { kind: "token", text: "Hel" } }));
    r.send(event({ epoch: 1, n: 2, turnId: "t-1", event: { kind: "token", text: "lo" } }));
    r.send(event({ epoch: 1, n: 3, turnId: "t-1", event: { kind: "message", text: "Hello" } }));

    const view = buildView({
      transcript: r.host.transcript(),
      status: r.host.status(),
      rung: "n/a",
      draft: "",
    });
    // The turn's text appears exactly once, as the message - the tokens
    // that fed it are suppressed.
    expect(view.lines.map((l) => l.text)).toEqual(["Hello"]);
  });

  test("the status line shows channel state + rung + input box, and an aborted-but-not-done turn is flagged while a completed one is not", () => {
    const r = rig();
    r.box.presence = true;
    r.send(attach({ conversationId: "conv-1", secret: r.secret }));
    // A turn that completes (has a done event).
    r.send(
      event({ epoch: 1, n: 1, turnId: "t-done", event: { kind: "message", text: "finished" } }),
    );
    r.send(event({ epoch: 1, n: 2, turnId: "t-done", event: { kind: "done", exitCode: 0 } }));
    // A turn left in flight, then a lease-expiry takeover aborts it. The
    // human process is gone (presence false), so the headless takeover is
    // legal and the channel is agent-gone.
    r.send(
      event({ epoch: 1, n: 3, turnId: "t-live", event: { kind: "message", text: "interrupted" } }),
    );
    r.box.now = 1_000 + 15_000;
    r.box.presence = false;
    const takeover = r.send(
      attach({ conversationId: "conv-1", secret: r.secret, profile: "headless-session" }),
    );
    expect(takeover.verdict).toBe("accepted");

    const view = buildView({
      transcript: r.host.transcript(),
      status: r.host.status(),
      rung: "observe",
      draft: "hi",
    });

    // The takeover succeeded, so the channel is now the live successor
    // (headless-session); the state indicator reflects the current state.
    expect(view.status).toContain("headless-session");
    expect(view.rung).toBe("rung:observe");
    expect(view.inputBox).toBe("> hi");

    // The completed turn's line is NOT flagged aborted; the interrupted
    // one IS - even though both turns received an abort-turn signal.
    const finished = view.lines.find((l) => l.text === "finished");
    const interrupted = view.lines.find((l) => l.text === "interrupted");
    expect(finished?.aborted).toBe(false);
    expect(interrupted?.aborted).toBe(true);
  });
});

describe("TUI render (M6.1)", () => {
  test("renderLines paints the view-model verbatim - body lines, a rule, the status+rung line, the input box - and paint writes them to the injected sink", () => {
    const view = buildView({
      transcript: {
        events: [{ seq: 2, epoch: 1, turnId: "t-1", event: { kind: "message", text: "hi" } }],
        inputs: [{ seq: 3, id: "in-1", text: "a question", mode: "queue", status: "applied" }],
        aborted: [],
      },
      status: "interactive-attached",
      rung: "hooks",
      draft: "type here",
    });
    const lines = renderLines(view);
    expect(lines[0]).toContain("hi");
    expect(lines.at(-1)).toBe("> type here");
    expect(
      lines.some((l) => l.includes("[interactive-attached]") && l.includes("rung:hooks")),
    ).toBe(true);

    let out = "";
    paint(view, (chunk) => {
      out += chunk;
    });
    expect(out).toContain("hi");
    expect(out).toContain("> type here");
    expect(out.startsWith("\x1b[2J")).toBe(true); // cleared before paint
  });

  test("a question renders as a question, not as a wall of JSON", () => {
    // The shape hcn actually emits (src/execution/open-session.ts): the
    // parsed block beside the message that carried it. lucid had no
    // `question` kind at all, so this fell to the `[kind]` fallback and
    // rendered as a bare `[question]` under the raw fenced block - which is
    // what a live conversation looked like the first time a harness asked
    // anything.
    const view = buildView({
      transcript: {
        events: [
          {
            seq: 2,
            turnId: "t1",
            event: {
              kind: "message",
              role: "assistant",
              text: 'No task came through.\n\n```hcn-question\n{"question":"x"}\n```\n',
            },
          },
          {
            seq: 3,
            turnId: "t1",
            event: {
              kind: "question",
              question: "What should I work on?",
              options: ["Draft the RFC", "Run the smoke lanes"],
              recommended: "Draft the RFC",
            },
          },
        ],
        inputs: [],
        aborted: [],
      } as unknown as Parameters<typeof buildView>[0]["transcript"],
      status: "headless-session",
      rung: "watch",
      draft: "",
    });
    const text = view.lines.map((l) => l.text).join("\n");

    // The fence is protocol, not prose: the projection drops it. The log
    // still holds the message verbatim.
    expect(text).not.toContain("hcn-question");
    expect(text).toContain("No task came through.");

    // And the question reads as one.
    expect(text).toContain("? What should I work on?");
    expect(text).toContain("1. Draft the RFC");
    expect(text).toContain("2. Run the smoke lanes");
    expect(text).toContain("recommended: Draft the RFC");
    expect(text).not.toContain("[question]");

    // Every row of a multi-row line stays in the conversation gutter.
    const painted = renderLines(view);
    const optionRows = painted.filter((r) => r.includes("Draft the RFC"));
    for (const row of optionRows) expect(row.startsWith("  ")).toBe(true);
  });
});

test("tool activity retains Codex string commands and accepts absent details", () => {
  const r = rig();
  r.send(attach({ conversationId: "conv-1", secret: r.secret }));
  const inputs = ["ls ./document", { command: "read ./plan" }, null];
  inputs.forEach((input, index) => {
    r.send(
      event({
        epoch: 1,
        n: index + 1,
        turnId: "tools",
        event: { kind: "tool", name: "shell", input },
      }),
    );
  });
  const view = buildView({
    transcript: r.host.transcript(),
    status: r.host.status(),
    rung: "",
    draft: "",
  });
  expect(view.lines.map((line) => line.text)).toEqual([
    "ls ./document",
    "shell: read ./plan",
    "shell",
  ]);
});

test("usage is bookkeeping and a tool result shows only when the harness flagged an error", () => {
  const r = rig();
  r.send(attach({ conversationId: "conv-1", secret: r.secret }));
  const events = [
    { kind: "tool", name: "Bash", input: { command: "make" }, callId: "c-1" },
    { kind: "usage", scope: "turn", inputTokens: 10, outputTokens: 2 },
    { kind: "tool-result", callId: "c-1", result: { stdout: "" }, isError: false },
    { kind: "tool-result", name: "Bash", callId: "c-2", result: "exit 2", isError: true },
    // No flag means unknown, and unknown is not shown as a failure.
    { kind: "tool-result", callId: "c-3", result: "?" },
  ];
  events.forEach((e, index) => {
    r.send(event({ epoch: 1, n: index + 1, turnId: "t-1", event: e }));
  });
  const view = buildView({
    transcript: r.host.transcript(),
    status: r.host.status(),
    rung: "",
    draft: "",
  });
  expect(view.lines.map((line) => line.text)).toEqual(["Bash: make", "✗ Bash failed"]);
});

test("a background job report is bookkeeping, not chat", () => {
  const r = rig();
  r.send(attach({ conversationId: "conv-1", secret: r.secret }));
  const events = [
    { kind: "background", id: "job-1", job: "shell", state: "running" },
    { kind: "message", role: "assistant", text: "Started the build." },
    { kind: "background", id: "job-1", job: "shell", state: "completed" },
  ];
  events.forEach((e, index) => {
    r.send(event({ epoch: 1, n: index + 1, turnId: "t-1", event: e }));
  });
  const view = buildView({
    transcript: r.host.transcript(),
    status: r.host.status(),
    rung: "",
    draft: "",
  });
  expect(view.lines.map((line) => line.text).join("\n")).not.toContain("[background]");
});

test("a subagent's message is tool activity and never hides the agent's own streamed reply", () => {
  const r = rig();
  r.send(attach({ conversationId: "conv-1", secret: r.secret }));
  r.send(
    event({
      epoch: 1,
      n: 1,
      turnId: "t-1",
      event: {
        kind: "message",
        role: "assistant",
        text: "Subagent finding",
        parentCallId: "agent-1",
      },
    }),
  );
  const transcript = r.host.transcript();
  // A recorded token delta of the main loop's reply in the same turn.
  const token = {
    ...transcript.events[0],
    seq: 0,
    event: { kind: "token", text: "Main reply so far" },
  };
  const view = buildView({
    transcript: { ...transcript, events: [token, ...transcript.events] } as typeof transcript,
    status: r.host.status(),
    rung: "",
    draft: "",
  });
  const lines = view.lines.filter((line) => line.kind === "agent");
  expect(lines.map((line) => [line.text, line.event])).toEqual([
    ["Main reply so far", "token"],
    ["Subagent finding", "tool"],
  ]);
});

test("an hcn warning is shown as a notice, not a bare kind", () => {
  const r = rig();
  r.send(attach({ conversationId: "conv-1", secret: r.secret }));
  r.send(
    event({
      epoch: 1,
      n: 1,
      turnId: "t-1",
      event: { kind: "warning", message: "stdout line over the limit; the turn recovered" },
    }),
  );
  const view = buildView({
    transcript: r.host.transcript(),
    status: r.host.status(),
    rung: "",
    draft: "",
  });
  expect(view.lines.map((line) => line.text)).toEqual([
    "! stdout line over the limit; the turn recovered",
  ]);
});

test("historical HCN refusal prose is replaced at presentation without rewriting the transcript", () => {
  const r = rig();
  r.send(attach({ conversationId: "conv-1", secret: r.secret }));
  r.send(
    event({
      epoch: 1,
      n: 1,
      turnId: "turn",
      event: {
        kind: "failure",
        class: "rejected",
        issue: "unsupported-option",
        message: "synthetic-private-stderr\u001b[31m",
      },
    }),
  );
  const transcript = r.host.transcript();
  const before = JSON.stringify(transcript);
  const view = buildView({ transcript, status: r.host.status(), rung: "hooks", draft: "" });
  expect(JSON.stringify(view)).not.toContain("synthetic-private-stderr");
  expect(JSON.stringify(transcript)).toBe(before);
});

describe("compaction (hcn ADR 0009)", () => {
  test("a compaction event renders a readable line carrying the harness's own token counts", () => {
    const view = buildView({
      transcript: {
        aborted: [],
        inputs: [],
        events: [
          { seq: 1, epoch: 1, turnId: "t", event: { kind: "compaction", state: "started" } },
          {
            seq: 2,
            epoch: 1,
            turnId: "t",
            event: {
              kind: "compaction",
              state: "compacted",
              trigger: "auto",
              tokensBefore: 42375,
              tokensAfter: 1793,
            },
          },
        ],
      } as unknown as Parameters<typeof buildView>[0]["transcript"],
      status: { state: "attached" } as unknown as Parameters<typeof buildView>[0]["status"],
      rung: "hooks",
      draft: "",
    });
    const texts = view.lines.filter((l) => l.event === "compaction").map((l) => l.text);
    expect(texts).toEqual(["⇄ compaction started", "⇄ compaction compacted 42375 → 1793 tokens"]);
  });
});
