import { expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseChatFiles } from "../../src/protocol/chat-files.js";
import { viewConversation } from "../../src/store/conversation-host.js";
import { createConversationRecord } from "../../src/store/store.js";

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
