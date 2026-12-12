import { expect, test } from "bun:test";
import { CHAT_METADATA_MAX, type ChatFile } from "../../src/protocol/chat-files.js";
import { TEXT_MAX } from "../../src/protocol/frames.js";
import { createInputSubmission } from "../../src/server/client/input-submission.js";

class TabStorage {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
  removeItem(key: string): void {
    this.values.delete(key);
  }
}

const snapshot: ChatFile = {
  hash: "1".repeat(64),
  bytes: 2048,
  name: "snapshot.png",
  contentType: "image/png",
};

const table: ChatFile = {
  hash: "2".repeat(64),
  bytes: 25_000_000,
  name: "table.bin",
  contentType: "application/octet-stream",
};

const files: readonly ChatFile[] = [snapshot, table];

test("a prior version 1 slot still recovers its text send unchanged", async () => {
  const storage = new TabStorage();
  const body = JSON.stringify({ id: "prior-send", text: "Words an older page saved" });
  storage.setItem(
    "lucid:unresolved-input:v1:prior-tab",
    JSON.stringify({
      artifactId: "prior-document",
      body,
      conversationId: "prior-tab",
      inputId: "prior-send",
      version: 1,
    }),
  );
  const sent: string[] = [];
  const controller = createInputSubmission({
    conversationId: "prior-tab",
    mintId: () => "unused",
    send: async (request) => {
      sent.push(request);
      return Response.json({ inputId: "prior-send", seq: 4, verdict: "accepted" });
    },
    storage,
  });
  const state = controller.current();
  expect(state.status).toBe("unresolved");
  if (state.status === "unresolved") {
    expect(state.files).toBeUndefined();
    expect(state.request.version).toBe(1);
    expect(state.request.artifactId).toBe("prior-document");
  }
  expect(state).toMatchObject({ text: "Words an older page saved" });
  expect(await controller.retry()).toEqual({ status: "accepted", inputId: "prior-send" });
  expect(sent).toEqual([body]);
  expect(storage.values.size).toBe(0);
});

test("a chat send keeps its exact request through a lost response and reload", async () => {
  const storage = new TabStorage();
  const sent: string[] = [];
  const make = (respond: () => Promise<Response>) =>
    createInputSubmission({
      conversationId: "chat-recovery",
      mintId: () => "chat-send",
      send: async (request) => {
        sent.push(request);
        return respond();
      },
      storage,
    });
  const lost = await make(async () => {
    throw new Error("The accepted response was lost");
  }).submit("Read both files", undefined, files);
  expect(lost).toEqual({
    status: "uncertain",
    reason: "The send result is unknown. Retry the same request to check it.",
    reload: false,
  });
  const body = JSON.stringify({ id: "chat-send", chat: { text: "Read both files", files } });
  expect(sent).toEqual([body]);
  const raw = [...storage.values.values()][0] ?? "null";
  expect(JSON.parse(raw)).toEqual({
    artifactId: null,
    body,
    conversationId: "chat-recovery",
    inputId: "chat-send",
    version: 2,
  });
  const reloaded = make(async () =>
    Response.json({ inputId: "chat-send", seq: 1, verdict: "accepted" }),
  );
  expect(reloaded.current()).toMatchObject({
    status: "unresolved",
    text: "Read both files",
    files,
  });
  expect((await reloaded.submit("A replacement send")).status).toBe("blocked");
  expect(await reloaded.retry()).toEqual({ status: "accepted", inputId: "chat-send" });
  expect(sent).toEqual([body, body]);
  expect(storage.values.size).toBe(0);
});

test("a chat admission refusal returns the text and files for editing", async () => {
  const storage = new TabStorage();
  const reason =
    "This session cannot receive files. Use a managed conversation or remove the files to send text.";
  let calls = 0;
  const controller = createInputSubmission({
    conversationId: "chat-refused",
    mintId: () => "refused-chat",
    send: async () => {
      calls++;
      return Response.json(
        { error: reason, inputId: "refused-chat", verdict: "refused" },
        {
          status: 400,
        },
      );
    },
    storage,
  });
  expect(await controller.submit("Keep these exact words", undefined, files)).toEqual({
    status: "refused",
    inputId: "refused-chat",
    artifactId: null,
    text: "Keep these exact words",
    files,
    reason,
  });
  expect(controller.current().status).toBe("idle");
  expect(storage.values.size).toBe(0);
  expect(calls).toBe(1);
});

test("an older server's bare text-required 400 is a known refusal on a first chat send", async () => {
  const storage = new TabStorage();
  const sent: string[] = [];
  let response = Response.json({ error: "text-required" }, { status: 400 });
  const controller = createInputSubmission({
    conversationId: "older-server",
    mintId: () => "older-send",
    send: async (request) => {
      sent.push(request);
      return response.clone();
    },
    storage,
  });
  expect(await controller.submit("Files for an older server", undefined, files)).toEqual({
    status: "refused",
    inputId: "older-send",
    artifactId: null,
    text: "Files for an older server",
    files,
    reason:
      "Attached files need a newer Lucid server. Upgrade the server for this conversation, then send the files again.",
  });
  expect(controller.current().status).toBe("idle");
  expect(storage.values.size).toBe(0);
  // The refusal released the tab, and that server still takes plain text.
  response = Response.json({ inputId: "older-send", seq: 1, verdict: "accepted" });
  expect(await controller.submit("Plain text still works")).toEqual({
    status: "accepted",
    inputId: "older-send",
  });
  expect(JSON.parse(sent[1] ?? "null")).toEqual({
    id: "older-send",
    text: "Plain text still works",
  });
});

test("a retry against an older server cannot resolve an unknown chat send", async () => {
  const storage = new TabStorage();
  const sent: string[] = [];
  let response = new Response("offline", { status: 502 });
  const make = () =>
    createInputSubmission({
      conversationId: "downgraded-server",
      mintId: () => "downgraded-send",
      send: async (request) => {
        sent.push(request);
        return response.clone();
      },
      storage,
    });
  expect((await make().submit("Sent before the server changed", undefined, files)).status).toBe(
    "uncertain",
  );
  response = Response.json({ error: "text-required" }, { status: 400 });
  const reloaded = make();
  expect(await reloaded.retry()).toEqual({
    status: "uncertain",
    reason:
      "The send result is unknown. This Lucid server is too old to check a file message, so the retry could not confirm it. Upgrade the server, then retry this saved send.",
    reload: false,
  });
  expect(reloaded.current()).toMatchObject({
    status: "unresolved",
    text: "Sent before the server changed",
    files,
  });
  response = Response.json({ inputId: "downgraded-send", seq: 2, verdict: "accepted" });
  expect(await reloaded.retry()).toEqual({ status: "accepted", inputId: "downgraded-send" });
  expect(sent).toHaveLength(3);
  expect(new Set(sent).size).toBe(1);
  expect(storage.values.size).toBe(0);
});

test("other error responses without a matching receipt stay unknown for chat sends", async () => {
  const storage = new TabStorage();
  let response = new Response("expired", { status: 401 });
  const controller = createInputSubmission({
    conversationId: "unverified-chat",
    mintId: () => "unverified-send",
    send: async () => response.clone(),
    storage,
  });
  expect(await controller.submit("Unverified words", undefined, files)).toMatchObject({
    status: "uncertain",
    reload: true,
  });
  for (const unverified of [
    Response.json(
      { error: "text-required", inputId: "another", verdict: "refused" },
      {
        status: 400,
      },
    ),
    Response.json({ error: "invalid-json" }, { status: 400 }),
    new Response("not JSON", { status: 502 }),
  ]) {
    response = unverified;
    expect(await controller.retry()).toMatchObject({ status: "uncertain", reload: false });
    expect(controller.current()).toMatchObject({
      status: "unresolved",
      text: "Unverified words",
      files,
    });
  }
  response = Response.json({ inputId: "unverified-send", seq: 1, verdict: "accepted" });
  expect(await controller.retry()).toEqual({ status: "accepted", inputId: "unverified-send" });
  expect(storage.values.size).toBe(0);
});

test("malformed chat slots show their text but never dispatch", async () => {
  const storage = new TabStorage();
  const sent: string[] = [];
  const make = () =>
    createInputSubmission({
      conversationId: "corrupt-chat",
      mintId: () => "corrupt-send",
      send: async (request) => {
        sent.push(request);
        throw new Error("Must not dispatch");
      },
      storage,
    });
  await make().submit("Readable words in a damaged slot", undefined, files);
  const key = [...storage.values.keys()][0] ?? "";
  const slot = JSON.parse(storage.getItem(key) ?? "{}") as Record<string, unknown>;
  const chat = JSON.parse(String(slot.body)) as { chat?: Record<string, unknown> };
  const wrapper = chat.chat ?? {};
  const corruptChat = (patch: (draft: Record<string, unknown>) => Record<string, unknown>) =>
    JSON.stringify({
      ...slot,
      body: JSON.stringify({ id: slot.inputId, chat: patch({ ...wrapper }) }),
    });
  const cases: readonly (readonly [label: string, readable: string | null, raw: string])[] = [
    [
      "unknown slot field",
      "Readable words in a damaged slot",
      JSON.stringify({ ...slot, extra: 1 }),
    ],
    [
      "an artifact target",
      "Readable words in a damaged slot",
      JSON.stringify({ ...slot, artifactId: "document" }),
    ],
    [
      "a missing slot field",
      "Readable words in a damaged slot",
      JSON.stringify({
        body: slot.body,
        conversationId: "corrupt-chat",
        inputId: slot.inputId,
        version: 2,
      }),
    ],
    [
      "an unknown version",
      "Readable words in a damaged slot",
      JSON.stringify({ ...slot, version: 3 }),
    ],
    [
      "text-only body under version 2",
      "plain",
      JSON.stringify({ ...slot, body: JSON.stringify({ id: slot.inputId, text: "plain" }) }),
    ],
    [
      "an artifact inside the wrapper",
      "Readable words in a damaged slot",
      JSON.stringify({
        ...slot,
        body: JSON.stringify({ artifactId: "document", chat: wrapper, id: slot.inputId }),
      }),
    ],
    [
      "an unknown chat field",
      "Readable words in a damaged slot",
      corruptChat((draft) => ({ ...draft, note: 1 })),
    ],
    [
      "chat without files",
      "Readable words in a damaged slot",
      corruptChat(({ text }) => ({ text })),
    ],
    [
      "empty files",
      "Readable words in a damaged slot",
      corruptChat((draft) => ({ ...draft, files: [] })),
    ],
    [
      "a repeated hash",
      "Readable words in a damaged slot",
      corruptChat((draft) => ({ ...draft, files: [snapshot, snapshot] })),
    ],
    [
      "a path on a file",
      "Readable words in a damaged slot",
      corruptChat((draft) => ({ ...draft, files: [{ ...snapshot, path: "/tmp/blob" }] })),
    ],
    [
      "a changed body id",
      "Readable words in a damaged slot",
      JSON.stringify({ ...slot, body: JSON.stringify({ chat: wrapper, id: "other-id" }) }),
    ],
    ["non-string text", null, corruptChat((draft) => ({ ...draft, text: 7 }))],
    ["oversized slot", null, "x".repeat(TEXT_MAX * 7 + CHAT_METADATA_MAX * 2 + 4097)],
  ];
  for (const [label, readable, raw] of cases) {
    storage.setItem(key, raw);
    const controller = make();
    const state = controller.current();
    if (state.status !== "invalid") throw new Error(`slot stayed usable: ${label}`);
    expect(state.text).toBe(readable);
    expect(state.reason).toBe(
      "E-COMP-08: Cannot read this tab's saved send. Inspect the transcript before discarding local recovery data.",
    );
    expect((await controller.retry()).status).toBe("blocked");
    expect((await controller.submit("A replacement send")).status).toBe("blocked");
    expect(controller.discardInvalid()).toBe(true);
    expect(controller.current().status).toBe("idle");
  }
  expect(sent).toHaveLength(1);
  expect(storage.values.size).toBe(0);
});

test("the slot bound leaves room for doubly escaped chat file metadata", () => {
  const storage = new TabStorage();
  const big: readonly ChatFile[] = Array.from({ length: 16 }, (_, index) => ({
    bytes: 25_000_000,
    contentType: "c".repeat(128),
    hash: `${index.toString(16).padStart(2, "0")}${"a".repeat(62)}`,
    name: "n".repeat(128),
  }));
  const raw = JSON.stringify({
    artifactId: null,
    body: JSON.stringify({
      id: "size-slot",
      chat: { files: big, text: "\u0001".repeat(TEXT_MAX) },
    }),
    conversationId: "size-check",
    inputId: "size-slot",
    version: 2,
  });
  // Larger than the text-only bound a version 1 reader enforces, still
  // within the doubled metadata allowance of RFC 37 revision 2.
  expect(raw.length).toBeGreaterThan(TEXT_MAX * 7 + 4096);
  expect(raw.length).toBeLessThanOrEqual(TEXT_MAX * 7 + CHAT_METADATA_MAX * 2 + 4096);
  const options = {
    conversationId: "size-check",
    mintId: () => "unused",
    send: async (): Promise<Response> => {
      throw new Error("Must not dispatch");
    },
    storage,
  };
  storage.setItem("lucid:unresolved-input:v1:size-check", raw);
  const state = createInputSubmission(options).current();
  expect(state.status).toBe("unresolved");
  if (state.status === "unresolved") expect(state.files?.length).toBe(16);
  storage.setItem(
    "lucid:unresolved-input:v1:size-check",
    "x".repeat(TEXT_MAX * 7 + CHAT_METADATA_MAX * 2 + 4097),
  );
  expect(createInputSubmission(options).current().status).toBe("invalid");
});

test("file sends never mix with a note and invalid files never leave the tab", async () => {
  const storage = new TabStorage();
  const sent: string[] = [];
  const controller = createInputSubmission({
    conversationId: "mixing",
    mintId: () => "mixed",
    send: async (request) => {
      sent.push(request);
      return Response.json({ inputId: "mixed", seq: 1, verdict: "accepted" });
    },
    storage,
  });
  expect(await controller.submit("A note with files", "document", files)).toEqual({
    status: "blocked",
    reason:
      "Attached files cannot join a document note. Remove the files, or send them in a chat message.",
  });
  expect(await controller.submit("Empty files", undefined, [])).toEqual({
    status: "blocked",
    reason: "The attached files are invalid. Remove them and attach the files again.",
  });
  const stale: ChatFile & { path: string } = { ...snapshot, path: "/tmp/x" };
  expect((await controller.submit("A stale file shape", undefined, [stale])).status).toBe(
    "blocked",
  );
  expect((await controller.submit("A repeated pick", undefined, [snapshot, snapshot])).status).toBe(
    "blocked",
  );
  expect(sent).toHaveLength(0);
  expect(storage.values.size).toBe(0);
  expect(controller.current().status).toBe("idle");
  expect((await controller.submit("Still fine after the rejections")).status).toBe("accepted");
  expect(JSON.parse(sent[0] ?? "null")).toEqual({
    id: "mixed",
    text: "Still fine after the rejections",
  });
});

test("a mismatched error cannot discard an unconfirmed file send", async () => {
  const controller = createInputSubmission({
    conversationId: "ambiguous",
    mintId: () => "mine",
    storage: new TabStorage(),
    send: async () =>
      Response.json({ error: "text-required", inputId: "another" }, { status: 400 }),
  });
  expect((await controller.submit("Keep this", undefined, files)).status).toBe("uncertain");
  expect(controller.current()).toMatchObject({ status: "unresolved", files });
});
