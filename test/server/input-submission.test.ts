import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServe } from "../../src/cli/serve.js";
import { encodeAnnotationBatch } from "../../src/protocol/annotations.js";
import type { ChatFile } from "../../src/protocol/chat-files.js";
import { createInputSubmission } from "../../src/server/client/input-submission.js";
import { offerProjectedContext } from "../../src/store/context-offer.js";
import {
  createConversationHost,
  openWriter,
  viewConversation,
} from "../../src/store/conversation-host.js";
import { createConversationRecord } from "../../src/store/store.js";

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

test("unusable recovery data stays visible and cannot send until explicitly discarded", async () => {
  const storage = new TabStorage();
  let calls = 0;
  const options = {
    conversationId: "broken-recovery",
    storage,
    mintId: () => "one-send",
    send: async (): Promise<Response> => {
      calls++;
      throw new Error("Lost response");
    },
  };
  await createInputSubmission(options).submit("A readable saved prompt");
  for (const [key, raw] of storage.values)
    storage.setItem(key, JSON.stringify({ ...JSON.parse(raw), version: 999 }));
  const reloaded = createInputSubmission(options);
  expect(reloaded.current()).toMatchObject({ status: "invalid", text: "A readable saved prompt" });
  expect((await reloaded.retry()).status).toBe("blocked");
  expect((await reloaded.submit("A replacement")).status).toBe("blocked");
  expect(reloaded.discardInvalid()).toBe(true);
  expect(reloaded.current().status).toBe("idle");
  expect(calls).toBe(1);
  expect(storage.values.size).toBe(0);
});

test("a stale controller cannot replace another unresolved send in the same tab", async () => {
  const storage = new TabStorage();
  const sent: string[] = [];
  const make = (inputId: string) =>
    createInputSubmission({
      conversationId: "one-tab",
      storage,
      mintId: () => inputId,
      send: async (body) => {
        sent.push(body);
        throw new Error("Response lost");
      },
    });
  const first = make("first");
  const stale = make("replacement");
  await first.submit("Original text");
  expect((await stale.submit("Do not replace it")).status).toBe("blocked");
  expect(sent).toHaveLength(1);
  expect(make("unused").current()).toMatchObject({ status: "unresolved", text: "Original text" });
});

test("an explicit admission refusal restores the request and clears recovery storage", async () => {
  const storage = new TabStorage();
  const submission = createInputSubmission({
    conversationId: "refused-send",
    mintId: () => "same-input",
    storage,
    send: async () =>
      Response.json(
        { verdict: "refused", inputId: "same-input", error: "input-queue-full" },
        { status: 429 },
      ),
  });
  expect(await submission.submit("Preserve these exact words", "document")).toEqual({
    status: "refused",
    inputId: "same-input",
    artifactId: "document",
    text: "Preserve these exact words",
    reason: "input-queue-full",
  });
  expect(submission.current().status).toBe("idle");
  expect(storage.values.size).toBe(0);
});

test("storage failures and unverified responses never authorize a replacement send", async () => {
  const storage = new TabStorage();
  let writesFail = true;
  let cleanupFails = false;
  let response = new Response("expired", { status: 401 });
  let calls = 0;
  const controller = createInputSubmission({
    conversationId: "storage-failure",
    mintId: () => "saved",
    storage: {
      getItem: (key) => storage.getItem(key),
      setItem: (key, value) => {
        if (writesFail) throw new Error("Quota exceeded");
        storage.setItem(key, value);
      },
      removeItem: (key) => {
        if (cleanupFails) throw new Error("Storage unavailable");
        storage.removeItem(key);
      },
    },
    send: async () => {
      calls++;
      return response.clone();
    },
  });
  expect((await controller.submit("Keep this prompt")).status).toBe("blocked");
  expect(calls).toBe(0);
  writesFail = false;
  expect(await controller.submit("Keep this prompt")).toMatchObject({
    status: "uncertain",
    reload: true,
  });
  for (const unverified of [
    Response.json({ verdict: "accepted", inputId: "another" }),
    new Response("not JSON"),
    Response.json({ verdict: "refused", error: "input-queue-full" }, { status: 429 }),
  ]) {
    response = unverified;
    expect((await controller.retry()).status).toBe("uncertain");
    expect(controller.current()).toMatchObject({ status: "unresolved", text: "Keep this prompt" });
  }
  response = Response.json({ verdict: "accepted", inputId: "saved" });
  cleanupFails = true;
  expect((await controller.retry()).status).toBe("uncertain");
  expect((await controller.submit("Replacement")).status).toBe("blocked");
  cleanupFails = false;
  expect((await controller.retry()).status).toBe("accepted");
  expect(controller.current().status).toBe("idle");
});

test("a lost response survives reload and server restart without sending another prompt", async () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-browser-receipt-"));
  const conversationId = "browser-retry";
  createConversationRecord(root, conversationId);
  let server = await startServe({ rootDir: root, port: 0 });
  const storage = new TabStorage();
  const requests: string[] = [];
  const send = async (body: string): Promise<Response> => {
    requests.push(body);
    return fetch(`${server.url}/api/conversations/${conversationId}/input`, {
      method: "POST",
      headers: { "x-lucid-token": server.token, "content-type": "application/json" },
      body,
    });
  };
  try {
    const first = createInputSubmission({
      conversationId,
      storage,
      mintId: () => "browser-fixed",
      send: async (body) => {
        await send(body);
        throw new Error("The accepted response was lost");
      },
    });
    expect((await first.submit("Keep the same prompt")).status).toBe("uncertain");
    expect(first.current().status).toBe("unresolved");
    await server.close();
    server = await startServe({ rootDir: root, port: 0 });
    const reloaded = createInputSubmission({
      conversationId,
      storage,
      mintId: () => "must-not-be-used",
      send,
    });
    expect(reloaded.current().status).toBe("unresolved");
    expect(requests).toHaveLength(1); // Reload never automatically sends.
    expect((await reloaded.submit("A replacement prompt")).status).toBe("blocked");
    expect((await reloaded.retry()).status).toBe("accepted");
    expect(requests).toHaveLength(2);
    expect(requests[1]).toBe(requests[0]);
    expect(reloaded.current().status).toBe("idle");
    const host = createConversationHost(join(root, conversationId), {
      now: () => 0,
      presence: () => undefined,
      executorLease: () => false,
      onEffect: () => {},
      onRecord: () => {},
    });
    try {
      expect(host.transcript().inputs.map(({ id, text }) => ({ id, text }))).toEqual([
        { id: "browser-fixed", text: "Keep the same prompt" },
      ]);
    } finally {
      host.close();
    }
  } finally {
    await server.close();
    rmSync(root, { force: true, recursive: true });
  }
});

test("a lost chat receipt reopens with the original files and refuses changed retries", async () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-file-receipt-"));
  const conversationId = "file-retry";
  const { paths } = createConversationRecord(root, conversationId);
  let server = await startServe({ rootDir: root, port: 0 });
  const url = () => `${server.url}/api/conversations/${conversationId}`;
  const headers = () => ({ "x-lucid-token": server.token });
  const storage = new TabStorage();
  const sent: string[] = [];
  const post = async (body: string) =>
    fetch(`${url()}/input`, {
      method: "POST",
      headers: { ...headers(), "content-type": "application/json" },
      body,
    });
  const options = {
    storage,
    conversationId,
    mintId: () => "chat-file",
    send: async (body: string) => {
      sent.push(body);
      return post(body);
    },
  };
  const upload = async (data: Uint8Array<ArrayBuffer>): Promise<ChatFile> => {
    const uploaded = await fetch(`${url()}/attachments`, {
      method: "POST",
      headers: {
        ...headers(),
        "x-lucid-filename": "example.bin",
        "content-type": "application/octet-stream",
      },
      body: data,
    });
    expect(uploaded.ok).toBe(true);
    const { hash, bytes, contentType, name } = (await uploaded.json()) as ChatFile;
    return { name, hash, contentType, bytes };
  };
  try {
    const firstBytes = Buffer.from("hello");
    const files = [await upload(firstBytes), await upload(Buffer.from([0, 255]))];
    const [original] = files;
    if (!original) throw Error("Missing test upload");
    const text =
      "Read this example verbatim\n" +
      encodeAnnotationBatch({
        artifactId: "sample",
        version: 1,
        notes: [{ note: "example", spots: [], files: [{ ...original, hash: "e".repeat(64) }] }],
      });
    const missingId = await post(JSON.stringify({ chat: { text, files } }));
    expect(missingId.status).toBe(400);
    expect(await missingId.json()).toMatchObject({
      verdict: "refused",
      error: expect.stringContaining("Invalid file message"),
    });
    let receipt: unknown;
    const first = createInputSubmission({
      ...options,
      send: async (body) => {
        const response = await options.send(body);
        receipt = await response.json();
        throw Error("response lost");
      },
    });
    expect((await first.submit(text, undefined, files)).status).toBe("uncertain");
    expect(JSON.parse(sent[0] ?? "null")).toEqual({ id: "chat-file", chat: { text, files } });
    expect(receipt).toEqual({ inputId: "chat-file", seq: 1, verdict: "accepted" });
    await server.close();
    server = await startServe({ rootDir: root, port: 0 });
    const restored = createInputSubmission(options);
    expect(restored.current()).toMatchObject({ status: "unresolved", text, files });
    expect(sent).toHaveLength(1);
    const transcript = (await (await fetch(url(), { headers: headers() })).json()) as {
      lines: unknown[];
    };
    expect(transcript.lines[0]).toMatchObject({ files, text });
    expect(transcript.lines[0]).not.toHaveProperty("batch");
    const catalog = await fetch(`${url()}/artifacts`, { headers: headers() });
    expect(catalog.ok).toBe(true);
    expect(await catalog.json()).toEqual({ artifacts: [], notes: {} });
    const host = createConversationHost(paths.dir, {
      now: () => 1,
      presence: () => undefined,
      executorLease: () => false,
      onEffect: () => {},
      onRecord: () => {},
    });
    try {
      expect(host.submitInput({ id: "chat-file", text })).toMatchObject({
        verdict: "refused",
        issue: "E-COMP-06",
      });
      const context = host.captureDispatch("chat-file", 0).context;
      expect(context.pending).toMatchObject({ text, files });
      const offered = offerProjectedContext(paths.dir, context);
      try {
        expect(offered.attachments.map((a) => a.hash)).toEqual(files.map((f) => f.hash));
      } finally {
        offered.close();
      }
    } finally {
      host.close();
    }
    rmSync(join(paths.dir, "files", original.hash));
    expect((await restored.retry()).status).toBe("accepted");
    expect(sent[1]).toBe(sent[0]);
    for (const body of [
      { text },
      { chat: { text, files: [...files].reverse() } },
      { chat: { text, files: [files[1]] } },
      { chat: { text, files: [{ ...files[0], name: "other.bin" }, files[1]] } },
    ]) {
      const response = await post(JSON.stringify({ id: "chat-file", ...body }));
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: "E-COMP-06" });
    }
    for (const body of [
      { text, files },
      { text, chat: { text, files } },
      { chat: { text, files: [] } },
      { chat: { text, files: [files[1], files[1]] } },
      { chat: { text, files: [{ ...files[1], path: "old" }] } },
      { chat: { text, files: [{ ...files[1], bytes: 1 }] } },
    ]) {
      expect(await (await post(JSON.stringify({ id: "other", ...body }))).json()).toMatchObject({
        verdict: "refused",
      });
    }
    const newBody = JSON.stringify({ id: "changed", chat: { text, files } });
    const missing = await post(newBody);
    expect(await missing.json()).toMatchObject({
      verdict: "refused",
      error: expect.stringContaining("unavailable"),
    });
    writeFileSync(join(paths.dir, "files", original.hash), Buffer.alloc(original.bytes));
    const changed = await post(newBody);
    expect(await changed.json()).toMatchObject({
      verdict: "refused",
      error: expect.stringContaining("unavailable"),
    });
    expect(viewConversation(paths.dir).transcript.inputs).toHaveLength(1);

    // Reattaching repairs the existing message without submitting a second copy.
    expect(await upload(firstBytes)).toEqual(original);
    const reopened = openWriter(paths.dir);
    try {
      const context = reopened.captureDispatch("chat-file", 0).context;
      const offered = offerProjectedContext(paths.dir, context);
      try {
        const path = offered.attachments[0]?.path;
        if (!path) throw Error("Missing repaired offer");
        expect(readFileSync(path)).toEqual(firstBytes);
      } finally {
        offered.close();
      }
      expect(reopened.transcript().inputs).toHaveLength(1);
    } finally {
      reopened.close();
    }
  } finally {
    await server.close();
    rmSync(root, { force: true, recursive: true });
  }
});
