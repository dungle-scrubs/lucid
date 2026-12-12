import { expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseChatFiles } from "../../src/protocol/chat-files.js";
import { openWriter, viewConversation } from "../../src/store/conversation-host.js";
import { createConversationRecord } from "../../src/store/store.js";
import { renderLines } from "../../src/tui/render.js";
import { buildView } from "../../src/tui/view.js";
import { chatUploads } from "../helpers/chat-files.js";

const file = {
  hash: "a".repeat(64),
  name: "report.pdf",
  contentType: "application/pdf",
  bytes: 42,
};

test("chat references have separate per-message and per-upload limits", () => {
  const files = Array.from({ length: 16 }, (_, i) => ({
    ...file,
    hash: i.toString(16).repeat(64),
    bytes: 25_000_000,
  }));
  expect(parseChatFiles(files)).toEqual(files);
  expect(parseChatFiles([...files, { ...file, hash: "ab".repeat(32) }])).toBeNull();
  for (const change of [
    { bytes: -1 },
    { bytes: 25_000_001 },
    { bytes: 0.5 },
    { hash: "bad" },
    { name: "" },
    { name: "a".repeat(129) },
    { contentType: "bad\nfield" },
    { path: "old" },
  ]) {
    expect(parseChatFiles([{ ...file, ...change }])).toBeNull();
  }
});

test("a malformed file input cannot reopen as a text message", () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-chat-fold-"));
  try {
    for (const [index, variant] of [
      { payloadVersion: 1, files: [file] },
      { payloadVersion: 2, files: [] },
      { payloadVersion: 2, files: undefined },
      { payloadVersion: 2, files: [file, file] },
      { payloadVersion: 3, files: [file] },
    ].entries()) {
      const { paths } = createConversationRecord(root, `case-${index}`);
      const entry = {
        at: 1,
        v: 1,
        src: "managed-input",
        payloadVersion: variant.payloadVersion,
        namingEligible: true,
        intent: { kind: "requested", attempt: 0 },
        input: { id: "with-file", mode: "queue", text: "Read it", files: variant.files },
      };
      appendFileSync(paths.logPath, `${JSON.stringify(entry)}\n`);
      expect(() => viewConversation(paths.dir)).toThrow("Unsupported managed input payload");
    }
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("a reopened chat receipt ignores JSON field order and preserves the context digest", () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-chat-replay-"));
  const { paths } = createConversationRecord(root, "example");
  const { files } = chatUploads(paths.dir);
  const input = { id: "example", mode: "queue" as const, text: "Read both", files };
  let host = openWriter(paths.dir);
  try {
    const result = host.acceptInput(input);
    expect(result.verdict).toBe("accepted");
    const digest = host.captureDispatch(input.id, 0).context.digest;
    host.close();
    // Reserialize the recorded references without changing the order of the files.
    const log = readFileSync(paths.logPath, "utf8")
      .trimEnd()
      .split("\n")
      .map((row) => {
        const entry = JSON.parse(row);
        if (entry.src === "managed-input")
          entry.input.files = files.map(({ contentType, name, bytes, hash }) => ({
            contentType,
            name,
            bytes,
            hash,
          }));
        return JSON.stringify(entry);
      });
    writeFileSync(paths.logPath, `${log.join("\n")}\n`);
    host = openWriter(paths.dir);
    expect(host.acceptInput(input)).toEqual(result);
    expect(host.captureDispatch(input.id, 0).context.digest).toBe(digest);
    expect(host.transcript().inputs).toHaveLength(1);
  } finally {
    host.close();
    rmSync(root, { force: true, recursive: true });
  }
});

test("terminal history shows each chat filename below the original message", () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-chat-terminal-"));
  const { paths } = createConversationRecord(root, "example");
  const host = openWriter(paths.dir);
  try {
    const { files } = chatUploads(paths.dir);
    expect(
      host.acceptInput({ id: "example", mode: "queue", text: "Read both", files }).verdict,
    ).toBe("accepted");
    const { transcript } = viewConversation(paths.dir);
    const lines = renderLines(
      buildView({ transcript, status: host.status(), rung: "watch", draft: "" }),
    );
    expect(lines[0]).toContain("Read both");
    expect(lines.slice(1, 3).map((line) => line.trim())).toEqual([
      "Attached file · same.data",
      "Attached file · same.data",
    ]);
  } finally {
    host.close();
    rmSync(root, { force: true, recursive: true });
  }
});
