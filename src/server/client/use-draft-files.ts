import * as React from "react";
import { ATTACHMENT_BYTES_MAX } from "../../protocol/attachment.js";
import type { ChatFile } from "../../protocol/chat-files.js";
import { TOKEN_HEADER } from "../constants.js";

/** A file attached to the message being written. Stored already - the hash
 * is the record's, not the page's - so the page holds a reference and a URL
 * to show it by, never a second copy of the bytes. */
export interface Attached extends ChatFile {
  /** An object URL for the thumbnail, or null for a file with no picture.
   *
   * An object URL rather than the endpoint's own: an `img` tag cannot send
   * the token header every `/api/` path requires, and putting a token in a
   * URL puts it in logs and referrers. The page fetches the bytes with the
   * header and shows what it already holds. */
  readonly url: string | null;
}

/** A file on its way to the store. The bytes are known the moment they are
 * chosen - `file.size` - and that is all the chip claims: a count, never a
 * percentage, because a fetch cannot report how much of the body has left. */
export interface Uploading {
  readonly id: string;
  readonly name: string;
  readonly bytes: number;
}

/** The substrate refusing an attach or a send (4a state 5, G2). The reason
 * rides on the chip and stays until it is dismissed: a toast that leaves on
 * its own would take the only statement of what happened with it. */
export interface Refusal {
  readonly id: string;
  /** What was refused, when the refusal is about a file. */
  readonly name: string | null;
  readonly reason: string;
}

/** Each composer or note owns its previews. Replacing the map invalidates
 * uploads still in flight, even if the next draft picks the same file. */
export function useDraftFiles(token: string | null, conversationId: string) {
  const owner = React.useRef(new Map<string, Attached>());
  const [files, setFiles] = React.useState<readonly Attached[]>([]);
  const [uploading, setUploading] = React.useState<readonly Uploading[]>([]);
  const [refusals, setRefusals] = React.useState<readonly Refusal[]>([]);
  const seq = React.useRef(0);
  const pending = React.useRef(0);
  const addRefusal = React.useCallback((name: string | null, reason: string) => {
    const id = `r${seq.current++}`;
    setRefusals((prev) => [...prev, { id, name, reason }]);
  }, []);
  const dismiss = (id: string) => setRefusals((prev) => prev.filter((r) => r.id !== id));
  const release = React.useCallback(() => {
    for (const file of owner.current.values()) {
      if (file.url !== null) URL.revokeObjectURL(file.url);
    }
    owner.current = new Map();
    pending.current = 0;
  }, []);
  React.useEffect(() => release, [release]);
  const reset = React.useCallback(() => {
    release();
    setFiles([]);
    setUploading([]);
    setRefusals([]);
  }, [release]);

  const restore = React.useCallback((saved: readonly ChatFile[]) => {
    for (const file of saved) {
      if (!owner.current.has(file.hash)) owner.current.set(file.hash, { ...file, url: null });
    }
    setFiles([...owner.current.values()]);
  }, []);
  // An upload can begin in the same event as submit, before the next render.
  const snapshot = React.useCallback(
    () =>
      pending.current
        ? null
        : Array.from(owner.current.values(), ({ hash, bytes, name, contentType }) => ({
            hash,
            bytes,
            name,
            contentType,
          })),
    [],
  );

  const remove = (hash: string) => {
    const file = owner.current.get(hash);
    if (!file) return;
    if (file.url !== null) URL.revokeObjectURL(file.url);
    owner.current.delete(hash);
    setFiles([...owner.current.values()]);
  };

  const attach = async (picked: FileList | readonly File[]): Promise<void> => {
    if (token === null || conversationId === "") return;
    const current = owner.current;
    // The file input clears its live list as soon as this callback returns.
    const batch = Array.from(picked, (file) => ({
      file,
      chip: { id: `u${seq.current++}`, name: file.name, bytes: file.size },
    }));
    pending.current += batch.length;
    setUploading((prev) => [...prev, ...batch.map((entry) => entry.chip)]);
    for (const { file, chip } of batch) {
      if (owner.current !== current) return;
      try {
        const res = await fetch(
          `/api/conversations/${encodeURIComponent(conversationId)}/attachments`,
          {
            method: "POST",
            headers: {
              [TOKEN_HEADER]: token,
              "x-lucid-filename": file.name,
              "content-type": file.type === "" ? "application/octet-stream" : file.type,
            },
            body: file,
          },
        );
        if (!res.ok) {
          const said = (await res.json().catch(() => ({}))) as { error?: string };
          // The real bound, not the prototype's: 25 MB is what this build
          // refuses, and the chip says that in the bound's own decimal
          // units - the coverage ruling names the exact wording.
          if (current === owner.current)
            addRefusal(
              file.name,
              said.error === "attachment-too-large"
                ? `over the ${ATTACHMENT_BYTES_MAX / 1_000_000} MB limit`
                : `could not attach: ${said.error ?? res.status}`,
            );
          continue;
        }
        const a = (await res.json()) as Omit<Attached, "url">;
        if (current !== owner.current || current.has(a.hash)) continue;
        let url: string | null = null;
        if (a.contentType.startsWith("image/")) {
          const got = await fetch(
            `/api/conversations/${encodeURIComponent(conversationId)}/attachments/${a.hash}`,
            { headers: { [TOKEN_HEADER]: token } },
          );
          if (got.ok) {
            const blob = await got.blob();
            // Served as an image only when the BYTES say so: a file that
            // claimed to be a picture and is not comes back as bytes and
            // gets the placeholder rather than a broken one.
            if (blob.type.startsWith("image/")) url = URL.createObjectURL(blob);
          }
        }
        if (owner.current !== current || current.has(a.hash)) {
          if (url !== null) URL.revokeObjectURL(url);
        } else {
          current.set(a.hash, { ...a, url });
          setFiles([...current.values()]);
        }
      } catch (e: unknown) {
        if (owner.current === current) addRefusal(file.name, `could not attach: ${String(e)}`);
      } finally {
        if (owner.current === current) {
          pending.current--;
          setUploading((prev) => prev.filter((item) => item !== chip));
        }
      }
    }
  };
  return {
    owner,
    files,
    snapshot,
    restore,
    uploading,
    refusals,
    attach,
    remove,
    reset,
    addRefusal,
    dismiss,
  };
}
