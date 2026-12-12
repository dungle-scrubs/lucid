import { expect } from "bun:test";
import { readFileSync } from "node:fs";
import {
  ANNOTATION_PREAMBLE_MARKER,
  encodeAnnotationBatch,
} from "../../src/protocol/annotations.js";
import type { ChatFile } from "../../src/protocol/chat-files.js";
import { putBlob } from "../../src/store/blobs.js";

export const quotedNote = encodeAnnotationBatch(
  { artifactId: "example", version: 1, notes: [{ note: "Example only", spots: [] }] },
  "Read both files. This is a quoted example.",
);

export function chatUploads(dir: string) {
  const content = [Buffer.from("Read me"), Buffer.from([0, 255, 1])];
  const files = content.map((bytes, i) => ({
    hash: putBlob(dir, bytes),
    bytes: bytes.length,
    name: "same.data",
    contentType: i === 0 ? "text/plain" : "application/octet-stream",
  }));
  const unused = putBlob(dir, Buffer.from("removed"));
  return {
    files,
    check(prompt: string, id: string) {
      const manifest = JSON.parse(
        prompt.split("\n\n").find((part) => part.startsWith('[{"entryId"')) ?? "null",
      ) as (ChatFile & { path: string; entryId: string })[];
      expect(manifest).toHaveLength(2);
      expect(prompt).not.toContain(ANNOTATION_PREAMBLE_MARKER);
      expect(prompt).not.toContain(unused);
      expect(prompt).not.toContain(dir);
      for (const [index, { path, ...reference }] of manifest.entries()) {
        const file = files[index],
          bytes = content[index];
        if (!file || !bytes) throw Error("Unexpected file");
        expect(reference).toEqual({ ...file, entryId: `input:${id}` });
        expect(readFileSync(path)).toEqual(bytes);
      }
      return manifest.map((file) => file.path);
    },
  };
}
