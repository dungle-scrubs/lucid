import { expect, test } from "bun:test";
import { projectConversationContext } from "../../src/store/conversation-context.js";

test("context quotes recorded roles and current artifact while keeping the pending request separate", () => {
  const context = projectConversationContext({
    through: 9,
    from: 0,
    pendingInputId: "next",
    transcript: {
      aborted: [],
      inputs: [
        { seq: 1, id: "first", text: "Keep the original API", mode: "queue", status: "applied" },
        { seq: 9, id: "next", text: "Continue the work", mode: "queue", status: "outstanding" },
      ],
      events: [
        {
          seq: 2,
          epoch: 1,
          turnId: "old",
          event: { kind: "message", role: "assistant", text: "The API stays compatible" },
        },
        {
          seq: 3,
          epoch: 1,
          turnId: "old",
          event: { kind: "tool", name: "read", input: "README.md", result: "Existing contract" },
        },
        {
          seq: 4,
          epoch: 1,
          turnId: "old",
          event: { kind: "identity", sessionId: "native", secret: "never-project-me" },
        },
      ],
    },
    artifacts: [
      {
        artifactId: "plan",
        version: 2,
        author: "human",
        contentType: "text/html",
        bytes: "<p>Reviewed revision</p>",
        hash: "a".repeat(64),
        at: 1,
      },
    ],
  });
  expect(context.pending).toMatchObject({ id: "input:next", text: "Continue the work" });
  expect(context.history.map((entry) => entry.id)).toEqual(["input:first", "event:2", "event:3"]);
  expect(context.history[1]).toMatchObject({
    role: "assistant",
    provenance: { epoch: 1, turnId: "old" },
  });
  expect(context.mandatory[0]).toMatchObject({
    id: "artifact:plan:2",
    role: "human",
    text: "<p>Reviewed revision</p>",
  });
  expect(JSON.stringify(context)).not.toContain("never-project-me");
  expect(JSON.stringify(context)).toContain("Existing contract");
});

test("context distinguishes waiting work and recorded fragments from completed messages", () => {
  const context = projectConversationContext({
    artifacts: [],
    from: 0,
    through: 6,
    pendingInputId: "current",
    transcript: {
      aborted: [],
      inputs: [
        { id: "waiting", mode: "queue", status: "outstanding", text: "Do this later", seq: 1 },
        { id: "current", mode: "queue", status: "outstanding", text: "Do this now", seq: 2 },
      ],
      events: [
        {
          seq: 3,
          epoch: 1,
          turnId: "partial",
          event: { kind: "token", text: "last observed fragment" },
        },
        {
          seq: 4,
          epoch: 1,
          turnId: "partial",
          event: { kind: "limit", code: "rate-limit", message: "Reset at 14:00" },
        },
      ],
    },
  });
  expect(context.history.find((e) => e.id === "input:waiting")?.provenance.status).toBe(
    "outstanding",
  );
  expect(context.history.find((e) => e.id === "event:3")?.provenance.gaps).toBe("possible");
  expect(context.history.find((e) => e.id === "event:4")).toMatchObject({ kind: "failure" });
  expect(JSON.stringify(context)).toContain("Reset at 14:00");
});

test("unclassified event content holds preparation instead of silently losing it or exporting its envelope", () => {
  expect(() =>
    projectConversationContext({
      artifacts: [],
      from: 0,
      through: 3,
      pendingInputId: "next",
      transcript: {
        aborted: [],
        inputs: [{ id: "next", seq: 2, mode: "queue", status: "outstanding", text: "Continue" }],
        events: [
          {
            seq: 1,
            epoch: 1,
            turnId: "previous",
            event: { kind: "new-result-format", payload: "unclassified payload" },
          },
        ],
      },
    }),
  ).toThrow("Unsupported conversation event");
});

test("an unfamiliar tool result field holds context instead of exporting an empty tool result", () => {
  expect(() =>
    projectConversationContext({
      artifacts: [],
      from: 0,
      through: 3,
      pendingInputId: "next",
      transcript: {
        aborted: [],
        inputs: [{ id: "next", seq: 2, mode: "queue", status: "outstanding", text: "Continue" }],
        events: [
          {
            seq: 1,
            epoch: 1,
            turnId: "previous",
            event: { kind: "tool", name: "Read", content: "Result in a future format" },
          },
        ],
      },
    }),
  ).toThrow("Unsupported tool event content");
});

test("a fresh continuation retains interrupted output and failure evidence without repeating completed deltas", () => {
  const context = projectConversationContext({
    artifacts: [],
    from: 0,
    through: 10,
    pendingInputId: "continue",
    transcript: {
      aborted: ["interrupted"],
      inputs: [
        { id: "continue", seq: 10, mode: "queue", status: "outstanding", text: "Finish it" },
      ],
      events: [
        { seq: 1, epoch: 1, turnId: "finished", event: { kind: "token", text: "Ready" } },
        {
          seq: 2,
          epoch: 1,
          turnId: "finished",
          event: { kind: "message", role: "assistant", text: "Ready" },
        },
        { seq: 3, epoch: 2, turnId: "interrupted", event: { kind: "token", text: "Changed " } },
        { seq: 4, epoch: 2, turnId: "interrupted", event: { kind: "token", text: "one file" } },
        {
          seq: 5,
          epoch: 2,
          turnId: "interrupted",
          event: {
            kind: "done",
            cause: "error",
            exitCode: 1,
            failure: { class: "process", message: "Worker lost", code: "E_CHILD" },
          },
        },
      ],
    },
  });
  expect(context.history.filter((e) => e.text === "Ready")).toHaveLength(1);
  expect(
    context.history
      .filter((e) => e.provenance.turnId === "interrupted")
      .map((e) => e.text)
      .join(" "),
  ).toContain("one file");
  expect(context.history).toContainEqual(
    expect.objectContaining({
      role: "assistant",
      text: "Changed ",
      provenance: expect.objectContaining({ completeness: "partial", interrupted: "true" }),
    }),
  );
  expect(JSON.stringify(context)).toContain("Worker lost");
  expect(JSON.stringify(context)).toContain("E_CHILD");
});

test("a compaction event is not conversation content, and never fails context preparation", () => {
  // hcn ADR 0009 added the `compaction` kind. Before lucid listed it, this
  // projector threw on it, so an hcn release emitting it broke context
  // preparation on exactly the harnesses lucid drives. The kind reports that
  // the harness replaced earlier turns with a summary; it carries no text a
  // reader contributed, so it projects to nothing.
  const context = projectConversationContext({
    artifacts: [],
    from: 0,
    through: 5,
    pendingInputId: "now",
    transcript: {
      aborted: [],
      inputs: [{ seq: 1, id: "now", text: "Carry on", mode: "queue", status: "outstanding" }],
      events: [
        {
          seq: 2,
          epoch: 1,
          turnId: "t",
          event: { kind: "compaction", state: "started" },
        },
        {
          seq: 3,
          epoch: 1,
          turnId: "t",
          event: {
            kind: "compaction",
            state: "compacted",
            trigger: "auto",
            tokensBefore: 42375,
            tokensAfter: 1793,
            durationMs: 25052,
            detail: "never-project-me",
          },
        },
        {
          seq: 4,
          epoch: 1,
          turnId: "t",
          event: { kind: "message", role: "assistant", text: "Still here" },
        },
      ],
    },
  });
  // Only the assistant message survives: both compaction events project to
  // nothing. The pending input is not history, it is the request being made.
  expect(context.history.map((entry) => entry.id)).toEqual(["event:4"]);
  expect(context.pending).toMatchObject({ id: "input:now", text: "Carry on" });
  expect(JSON.stringify(context)).not.toContain("never-project-me");
  expect(JSON.stringify(context)).not.toContain("compaction");
});

test("a tool call's native id and its recorded result reach the context whole, and usage never does", () => {
  const context = projectConversationContext({
    artifacts: [],
    from: 0,
    through: 6,
    pendingInputId: "next",
    transcript: {
      aborted: [],
      inputs: [{ id: "next", seq: 5, mode: "queue", status: "outstanding", text: "Continue" }],
      events: [
        {
          seq: 1,
          epoch: 1,
          turnId: "previous",
          event: { kind: "tool", name: "Bash", input: { command: "ls" }, callId: "call-7" },
        },
        {
          seq: 2,
          epoch: 1,
          turnId: "previous",
          event: {
            kind: "tool-result",
            callId: "call-7",
            result: { stdout: "README.md", details: { exitCode: 0 } },
            isError: false,
          },
        },
        {
          seq: 3,
          epoch: 1,
          turnId: "previous",
          event: { kind: "usage", scope: "turn", inputTokens: 12, outputTokens: 3, costUsd: 0.01 },
        },
        {
          seq: 4,
          epoch: 1,
          turnId: "previous",
          event: { kind: "tool-result", name: "Read", result: "not found" },
        },
      ],
    },
  });
  expect(context.history.map((entry) => entry.id)).toEqual(["event:1", "event:2", "event:4"]);
  expect(context.history[0]).toMatchObject({ kind: "tool", role: "tool" });
  expect(JSON.parse(context.history[0]?.text ?? "")).toEqual({
    name: "Bash",
    callId: "call-7",
    input: { command: "ls" },
  });
  expect(JSON.parse(context.history[1]?.text ?? "")).toEqual({
    callId: "call-7",
    result: { stdout: "README.md", details: { exitCode: 0 } },
    isError: false,
  });
  // An absent error flag stays absent: unknown is not success.
  expect(JSON.parse(context.history[2]?.text ?? "")).toEqual({ name: "Read", result: "not found" });
  expect(JSON.stringify(context)).not.toContain("costUsd");
});

test("hcn 0.10 subagent steps, shell exit codes and background jobs prepare context", () => {
  // Shapes from hcn 0.9.19 (background, parentCallId) and 0.10.2 (exitCode).
  const context = projectConversationContext({
    artifacts: [],
    from: 0,
    through: 6,
    pendingInputId: "next",
    transcript: {
      aborted: [],
      inputs: [{ id: "next", seq: 5, mode: "queue", status: "outstanding", text: "Continue" }],
      events: [
        {
          seq: 1,
          epoch: 1,
          turnId: "previous",
          event: {
            kind: "tool",
            name: "Bash",
            input: { command: "false" },
            callId: "call-9",
            parentCallId: "agent-1",
          },
        },
        {
          seq: 2,
          epoch: 1,
          turnId: "previous",
          event: {
            kind: "tool-result",
            callId: "call-9",
            result: "Exit code 1",
            isError: true,
            exitCode: 1,
            parentCallId: "agent-1",
          },
        },
        {
          seq: 4,
          epoch: 1,
          turnId: "previous",
          event: { kind: "warning", message: "stdout line over the limit; the turn recovered" },
        },
        {
          seq: 3,
          epoch: 1,
          turnId: "previous",
          event: {
            kind: "background",
            id: "job-1",
            job: "agent",
            state: "completed",
            callId: "agent-1",
          },
        },
      ],
    },
  });
  // A background observation is the harness reporting on its own jobs, and a
  // warning is hcn reporting on the stream. Neither is something the agent
  // said or was told: both project to nothing.
  expect(context.history.map((entry) => entry.id)).toEqual(["event:1", "event:2"]);
  expect(JSON.parse(context.history[0]?.text ?? "")).toEqual({
    name: "Bash",
    callId: "call-9",
    parentCallId: "agent-1",
    input: { command: "false" },
  });
  expect(JSON.parse(context.history[1]?.text ?? "")).toEqual({
    callId: "call-9",
    parentCallId: "agent-1",
    result: "Exit code 1",
    isError: true,
    exitCode: 1,
  });
});

test("hcn 0.9.19 subagent messages project as tool-scoped observations, never as the assistant's reply", () => {
  // A subagent's own message carries parentCallId: it is output of the
  // Agent call that made it, not the main loop's words. Projected as a
  // tool entry it rides beside that call's results; projected as an
  // assistant message it would enter a fresh session's context speaking
  // for the agent - and it would count as the turn's last message, dropping
  // partial tokens no completed reply ever superseded.
  const context = projectConversationContext({
    artifacts: [],
    from: 0,
    through: 4,
    pendingInputId: "next",
    transcript: {
      aborted: [],
      inputs: [{ id: "next", seq: 3, mode: "queue", status: "outstanding", text: "Continue" }],
      events: [
        {
          seq: 1,
          epoch: 1,
          turnId: "previous",
          event: { kind: "token", text: "partial reply" },
        },
        {
          seq: 2,
          epoch: 1,
          turnId: "previous",
          event: {
            kind: "message",
            role: "assistant",
            text: "Subagent finished the sweep",
            parentCallId: "agent-1",
          },
        },
      ],
    },
  });
  expect(context.history.map((entry) => entry.id)).toEqual(["event:1", "event:2"]);
  // The subagent's words are an observation of the call that produced them.
  expect(context.history[1]).toMatchObject({ kind: "tool", role: "tool" });
  expect(JSON.parse(context.history[1]?.text ?? "")).toEqual({
    parentCallId: "agent-1",
    text: "Subagent finished the sweep",
  });
  // The main loop's own partial token survived: no full reply superseded it.
  expect(context.history[0]).toMatchObject({
    kind: "message",
    role: "assistant",
    text: "partial reply",
    provenance: { completeness: "partial", gaps: "possible" },
  });
});

test("an unfamiliar tool result field holds context like an unfamiliar tool field", () => {
  expect(() =>
    projectConversationContext({
      artifacts: [],
      from: 0,
      through: 3,
      pendingInputId: "next",
      transcript: {
        aborted: [],
        inputs: [{ id: "next", seq: 2, mode: "queue", status: "outstanding", text: "Continue" }],
        events: [
          {
            seq: 1,
            epoch: 1,
            turnId: "previous",
            event: { kind: "tool-result", name: "Read", envelope: "a future format" },
          },
        ],
      },
    }),
  ).toThrow("Unsupported tool result content");
});
