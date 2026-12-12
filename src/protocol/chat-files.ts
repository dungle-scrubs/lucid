import type { AttachedFile } from "./annotations.js";
import { withinAttachmentBound } from "./attachment.js";
import { isWireId, TEXT_MAX } from "./frames.js";

export type ChatFile = Omit<AttachedFile, "path">;
// Limit one message to 400 MB of local copies even at the individual upload limit.
export const CHAT_FILES_MAX = 16;
export const CHAT_METADATA_MAX = 16 * 1024;

export function parseChatFiles(value: unknown): readonly ChatFile[] | null {
  if (!Array.isArray(value) || !value.length || value.length > CHAT_FILES_MAX) return null;
  const files: ChatFile[] = [];
  const seen = new Set<string>();
  for (const file of value) {
    if (!file || typeof file !== "object" || Object.keys(file).length !== 4) return null;
    const { hash, bytes, name, contentType } = file;
    if (
      typeof hash !== "string" ||
      !/^[0-9a-f]{64}$/.test(hash) ||
      seen.has(hash) ||
      !withinAttachmentBound(bytes) ||
      typeof name !== "string" ||
      !isWireId(name) ||
      typeof contentType !== "string" ||
      !isWireId(contentType)
    )
      return null;
    files.push({ hash, bytes, name, contentType });
    seen.add(hash);
  }
  return JSON.stringify(files).length <= CHAT_METADATA_MAX ? files : null;
}

/** A separate shape keeps a text-only server from accepting part of the request. */
export function parseFileMessage(body: unknown) {
  if (
    !body ||
    typeof body !== "object" ||
    Object.keys(body).length !== 2 ||
    !("id" in body) ||
    typeof body.id !== "string" ||
    !isWireId(body.id) ||
    !("chat" in body)
  )
    return null;
  const chat = body.chat;
  if (
    !chat ||
    typeof chat !== "object" ||
    Object.keys(chat).length !== 2 ||
    !("files" in chat) ||
    !("text" in chat) ||
    typeof chat.text !== "string" ||
    !chat.text.trim() ||
    chat.text.length > TEXT_MAX
  )
    return null;
  const files = parseChatFiles(chat.files);
  return files ? { id: body.id, text: chat.text, files } : null;
}
