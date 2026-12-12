import {
  CHAT_METADATA_MAX,
  type ChatFile,
  parseChatFiles,
  parseFileMessage,
} from "../../protocol/chat-files.js";
import { isWireId, TEXT_MAX } from "../../protocol/frames.js";

/** A saved text send: the exact v1 request plus the artifact it was
 * addressed to. */
type SavedTextRequest = {
  readonly artifactId: string | null;
  readonly body: string;
  readonly conversationId: string;
  readonly inputId: string;
  readonly version: 1;
};

/** A saved chat send: the exact v2 request. The body carries only id and
 * chat, and a file-bearing send is never addressed to an artifact. */
type SavedChatRequest = {
  readonly artifactId: null;
  readonly body: string;
  readonly conversationId: string;
  readonly inputId: string;
  readonly version: 2;
};

type SavedRequest = SavedTextRequest | SavedChatRequest;

export type InputSubmissionState =
  | { readonly status: "idle" }
  | {
      readonly status: "unresolved";
      readonly request: SavedRequest;
      readonly text: string;
      readonly files?: readonly ChatFile[];
    }
  | { readonly status: "invalid"; readonly reason: string; readonly text: string | null };

export type InputSubmissionResult =
  | { readonly status: "accepted"; readonly inputId: string }
  | {
      readonly status: "refused";
      readonly inputId: string;
      readonly artifactId: string | null;
      readonly text: string;
      readonly reason: string;
      readonly files?: readonly ChatFile[];
    }
  | { readonly status: "uncertain"; readonly reason: string; readonly reload: boolean }
  | { readonly status: "blocked"; readonly reason: string };

interface SubmissionOptions {
  readonly conversationId: string;
  readonly mintId: () => string;
  readonly send: (body: string) => Promise<Response>;
  readonly storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
}

export interface InputSubmission {
  current(): InputSubmissionState;
  discardInvalid(): boolean;
  retry(): Promise<InputSubmissionResult>;
  submit(
    text: string,
    artifactId?: string,
    files?: readonly ChatFile[],
  ): Promise<InputSubmissionResult>;
}

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The saved body string is serialized again inside the saved record, so a
 * six-character Unicode escape gains a second backslash (TEXT_MAX * 7) and
 * doubly escaped chat file metadata needs twice its own bound (RFC 37 r2). */
const SAVED_MAX = TEXT_MAX * 7 + CHAT_METADATA_MAX * 2 + 4096;

/** A server that predates chat files answers a chat wrapper with this bare
 * 400 and no verdict: it wants text at the top level and never recorded the
 * request. No response of the current server matches this shape for a chat
 * wrapper, because its refusals all carry a verdict. */
const bareTextRequired = (receipt: Record<string, unknown>): boolean =>
  Object.keys(receipt).length === 1 && receipt.error === "text-required";

/** One tab-local request, persisted before transport. The accepted log remains
 * the receipt authority. Restoring this controller never sends a request.
 * Version 1 slots carry a text request, version 2 a chat wrapper with file
 * references; both reuse the same tab key. */
export function createInputSubmission(options: SubmissionOptions): InputSubmission {
  const { conversationId, mintId, send, storage } = options;
  const key = `lucid:unresolved-input:v1:${conversationId}`;
  let active = false;
  let state: InputSubmissionState;
  const load = (): InputSubmissionState => {
    let readable: string | null = null;
    try {
      const raw = storage.getItem(key);
      if (raw === null) return { status: "idle" };
      if (raw.length > SAVED_MAX) throw new Error("Saved request is too large");
      const saved: unknown = JSON.parse(raw);
      const body: unknown =
        object(saved) && typeof saved.body === "string" ? JSON.parse(saved.body) : null;
      const chat: unknown = object(body) ? body.chat : null;
      const readableText = (source: unknown): string | null =>
        object(source) && typeof source.text === "string" && source.text.length <= TEXT_MAX
          ? source.text
          : null;
      if (object(saved) && saved.conversationId === conversationId)
        readable = readableText(body) ?? readableText(chat);
      if (
        !object(saved) ||
        (saved.version !== 1 && saved.version !== 2) ||
        saved.conversationId !== conversationId ||
        typeof saved.inputId !== "string" ||
        !isWireId(saved.inputId) ||
        typeof saved.body !== "string" ||
        !(
          saved.artifactId === null ||
          (typeof saved.artifactId === "string" && isWireId(saved.artifactId))
        )
      )
        throw new Error("Saved request is invalid");
      if (saved.version === 2) {
        const message = parseFileMessage(body);
        if (
          saved.artifactId !== null ||
          Object.keys(saved).length !== 5 ||
          message?.id !== saved.inputId
        )
          throw new Error("Saved request payload is invalid");
        return {
          status: "unresolved",
          request: {
            artifactId: null,
            body: saved.body,
            conversationId,
            inputId: saved.inputId,
            version: 2,
          },
          text: message.text,
          files: message.files,
        };
      }
      if (
        !object(body) ||
        body.id !== saved.inputId ||
        typeof body.text !== "string" ||
        body.text.length > TEXT_MAX ||
        body.text.trim() === "" ||
        Object.keys(body).some((name) => name !== "id" && name !== "text")
      )
        throw new Error("Saved request payload is invalid");
      return {
        status: "unresolved",
        request: {
          artifactId: saved.artifactId,
          body: saved.body,
          conversationId,
          inputId: saved.inputId,
          version: 1,
        },
        text: body.text,
      };
    } catch {
      return {
        status: "invalid",
        text: readable,
        reason:
          "E-COMP-08: Cannot read this tab's saved send. Inspect the transcript before discarding local recovery data.",
      };
    }
  };
  state = load();
  const clearSaved = () => {
    storage.removeItem(key);
    if (storage.getItem(key) !== null) throw new Error("Saved send cleanup failed");
    state = { status: "idle" };
  };
  /** One network attempt at the saved request. `first` is true only for the
   * attempt made by the submit that just saved this request: a later retry
   * follows at least one attempt whose outcome is unknown. */
  const deliver = async (first: boolean): Promise<InputSubmissionResult> => {
    if (active || state.status !== "unresolved")
      return { status: "blocked", reason: "Resolve the saved send before starting another." };
    const { request, text, files } = state;
    active = true;
    try {
      const response = await send(request.body);
      if (response.status === 401)
        return { status: "uncertain", reason: "Reload, then retry this saved send.", reload: true };
      const receipt: unknown = await response.json();
      if (
        response.ok &&
        object(receipt) &&
        receipt.verdict === "accepted" &&
        receipt.inputId === request.inputId
      ) {
        clearSaved();
        return { status: "accepted", inputId: request.inputId };
      }
      if (
        !response.ok &&
        object(receipt) &&
        receipt.verdict === "refused" &&
        receipt.inputId === request.inputId &&
        typeof receipt.error === "string"
      ) {
        clearSaved();
        return {
          status: "refused",
          inputId: request.inputId,
          artifactId: request.artifactId,
          text,
          ...(files === undefined ? {} : { files }),
          reason: receipt.error,
        };
      }
      if (
        files !== undefined &&
        response.status === 400 &&
        object(receipt) &&
        bareTextRequired(receipt)
      ) {
        // An older server rejected this chat wrapper outright, so a first
        // attempt is a known refusal. On a retry the first attempt may have
        // reached a newer server before a restart or downgrade, so the
        // outcome stays unknown: this server can neither confirm nor refuse
        // it, and the saved send waits for an upgrade.
        if (!first)
          return {
            status: "uncertain",
            reason:
              "The send result is unknown. This Lucid server is too old to check a file message, so the retry could not confirm it. Upgrade the server, then retry this saved send.",
            reload: false,
          };
        clearSaved();
        return {
          status: "refused",
          inputId: request.inputId,
          artifactId: request.artifactId,
          text,
          files,
          reason:
            "Attached files need a newer Lucid server. Upgrade the server for this conversation, then send the files again.",
        };
      }
      return {
        status: "uncertain",
        reason: "The send result is unknown. Retry the same request to check it.",
        reload: false,
      };
    } catch {
      return {
        status: "uncertain",
        reason: "The send result is unknown. Retry the same request to check it.",
        reload: false,
      };
    } finally {
      active = false;
    }
  };
  return {
    current: () => state,
    discardInvalid: (): boolean => {
      if (active || state.status !== "invalid") return false;
      try {
        storage.removeItem(key);
        if (storage.getItem(key) !== null) return false;
        state = { status: "idle" };
        return true;
      } catch {
        return false;
      }
    },
    retry: () => deliver(false),
    submit: async (text, artifactId, files): Promise<InputSubmissionResult> => {
      if (!active && state.status === "idle") state = load();
      if (active || state.status !== "idle")
        return { status: "blocked", reason: "Resolve the saved send before starting another." };
      const inputId = mintId();
      if (
        !isWireId(inputId) ||
        text.trim() === "" ||
        text.length > TEXT_MAX ||
        (artifactId !== undefined && !isWireId(artifactId))
      )
        return { status: "blocked", reason: "The prompt or its identity is invalid." };
      // The files decide the request version, so validate them before
      // anything is saved or sent: a chat wrapper carries only what
      // parseChatFiles accepts, never a path or a repeated hash.
      const chatFiles = files === undefined ? undefined : parseChatFiles(files);
      if (chatFiles === null)
        return {
          status: "blocked",
          reason: "The attached files are invalid. Remove them and attach the files again.",
        };
      if (chatFiles !== undefined && artifactId !== undefined)
        return {
          status: "blocked",
          reason:
            "Attached files cannot join a document note. Remove the files, or send them in a chat message.",
        };
      const request: SavedRequest =
        chatFiles === undefined
          ? {
              artifactId: artifactId ?? null,
              body: JSON.stringify({ id: inputId, text }),
              conversationId,
              inputId,
              version: 1,
            }
          : {
              artifactId: null,
              body: JSON.stringify({ id: inputId, chat: { text, files: chatFiles } }),
              conversationId,
              inputId,
              version: 2,
            };
      try {
        const serialized = JSON.stringify(request);
        storage.setItem(key, serialized);
        if (storage.getItem(key) !== serialized) throw new Error("Saved send readback differs");
        state =
          chatFiles === undefined
            ? { status: "unresolved", request, text }
            : { status: "unresolved", request, text, files: chatFiles };
      } catch {
        state = load();
        return {
          status: "blocked",
          reason:
            "E-COMP-08: Cannot save this send for recovery. Nothing was sent. Browser storage may be unavailable or full. Resolve saved sends in other conversations in this tab, or reduce this prompt.",
        };
      }
      return deliver(true);
    },
  };
}
