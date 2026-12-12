import { readdirSync } from "node:fs";
import { declaredTheme, refuseUnmanaged } from "../protocol/artifact-theme.js";
import { HubError } from "../protocol/hub-errors.js";
import { atomicSidecar } from "../store/atomic-file.js";
import { openWriter } from "../store/conversation-host.js";
import { CreationError, createWithReceipt } from "../store/creation.js";
import { pathsForDir } from "../store/errors.js";
import { LockError } from "../store/flock.js";
import { acquirePresence } from "../store/presence.js";
import { WorkingFolderError } from "../store/project-directory.js";
import { readRecordMetadata, withRecordLock } from "../store/record-identity.js";
import type { HandoffRequest } from "./handoff-request.js";
import type { Conversations } from "./record-addressing.js";
import { commandRecordDir, conversations } from "./record-addressing.js";

const FILE_CONTINUATION_CONFLICT =
  "This continuation ID belongs to a message with files. Check the saved message before starting another task.";

export interface HandoffResult {
  readonly artifactUrl: string;
  readonly continuation: {
    readonly idempotent: boolean;
    readonly inputId: string;
    readonly seq: number;
  };
  readonly conversationId: string;
  readonly publication: { readonly status: "published"; readonly version: number };
}

/** Create the record shell, append the artifact and continuation, return the URL.
 * Presence is held across the appends, then released. No native-publication
 * requirement is recorded: the continuation is an ordinary candidate. */
export async function runHandoff(
  request: HandoffRequest,
  rootDir?: string,
): Promise<HandoffResult> {
  const records: Conversations = conversations(rootDir);
  // The theme guard runs before any durable write: no record shell, no
  // receipt, no version on refusal. A creationId that resolves to an
  // existing record is a retry; the artifact-exists exemption below
  // decides it after opening, so fresh creations refuse here.
  const markedUnmanaged = request.theme === "unmanaged";
  if (request.conversationId === undefined) {
    let prior: readonly { conversationId: string; request: unknown }[] | undefined;
    try {
      prior = await records.discoveryIndex.receipts(String(request.creationId));
    } catch {
      // An unreadable receipt index refuses later at creation; the guard
      // stays out of its way. A missing root means no receipt exists.
      try {
        readdirSync(records.rootDir);
      } catch {
        prior = [];
      }
    }
    if (
      prior !== undefined &&
      prior.length === 0 &&
      declaredTheme(request.artifact.bytes) === "unmanaged" &&
      !markedUnmanaged
    )
      refuseUnmanaged();
  }
  let id: string;
  if (request.conversationId !== undefined) {
    id = request.conversationId;
  } else {
    // Defaults resolve once, in the parser. This function takes shaped settings as-is.
    const settings = request.settings;
    try {
      const created = await createWithReceipt(
        records.rootDir,
        String(request.creationId),
        { settings, workingDirectory: request.workingDirectory, handoff: true },
        async () => settings,
        records.discoveryIndex,
      );
      id = created.conversationId;
    } catch (cause) {
      if (cause instanceof CreationError)
        throw new HubError(cause.message, cause.code, cause.status, [
          cause.status === 503 ? "Retry the same request" : "Review creation request",
        ]);
      if (cause instanceof WorkingFolderError)
        throw new HubError(cause.message, "E-HUB-04", 400, ["Choose a working folder"]);
      throw cause;
    }
  }
  const dir = commandRecordDir(records, id);
  // A retry that finds a record from before the marker existed heals it:
  // the marker only labels handoff origin, which this command proves by
  // running. Existing-record handoffs naming another record's ID keep
  // whatever marker that record holds.
  if (request.conversationId === undefined)
    withRecordLock(pathsForDir(dir), id, () => {
      const meta = readRecordMetadata(dir);
      if (meta.handoff !== true)
        atomicSidecar(pathsForDir(dir).metaPath, { ...meta, handoff: true });
    });
  // Presence is the race guard across the appends below. Both acquisitions
  // sit inside the try so every throw path releases exactly what it holds:
  // a failed acquire holds nothing, a failed open releases presence.
  let presence: { release(): void } | undefined;
  const host = (() => {
    try {
      presence = acquirePresence(dir, id, { timeoutMs: 0 });
    } catch (cause) {
      if (cause instanceof LockError && cause.code === "lock-timeout")
        throw new HubError(
          "The conversation is busy. Retry the handoff after the current holder detaches.",
          "E-HUB-03",
          409,
        );
      throw cause;
    }
    try {
      return openWriter(dir, {});
    } catch (cause) {
      presence.release();
      presence = undefined;
      throw cause;
    }
  })();
  let closed = false;
  try {
    // Another caller can finish between receipt lookup and presence acquisition.
    // Decide against the record we hold, even if we expected an empty shell.
    const priorArtifact = host.readArtifact(request.artifact.artifactId, request.artifact.version);
    if (priorArtifact && priorArtifact.bytes !== request.artifact.bytes)
      throw new HubError(
        "This handoff was retried with different artifact bytes. Reconcile the request and retry with a fresh creation ID.",
        "E-HUB-02",
        409,
      );
    const inputs = host.snapshot().transcript.inputs;
    const firstInput = inputs[0];
    if (request.conversationId !== undefined) {
      if (inputs.some((input) => input.id === request.continuation.inputId))
        throw new HubError(
          "Continuation refused (input-id-reused). Use a new input ID for this conversation.",
          "E-HUB-02",
          409,
        );
    } else if (firstInput) {
      // A creation key covers the initial task. Later conversation inputs
      // and versions cannot serve as receipts for that creation.
      if (firstInput.id !== request.continuation.inputId)
        throw new HubError(
          "This handoff was retried with a different continuation. Reconcile the request and retry with a fresh creation ID.",
          "E-HUB-02",
          409,
        );
      if (firstInput.files || firstInput.text !== request.continuation.text)
        throw new HubError(
          firstInput.files
            ? FILE_CONTINUATION_CONFLICT
            : "This continuation ID was used with different text. Use a new creation ID.",
          "E-HUB-02",
          409,
        );
      const header = host
        .artifactVersions()
        .get(request.artifact.artifactId)
        ?.get(request.artifact.version);
      if (!priorArtifact || !header || header.afterSeq >= firstInput.seq)
        throw new HubError(
          "This document version was not published before the first task. Check the request or use a new creation ID.",
          "E-HUB-02",
          409,
        );
      host.close();
      closed = true;
      presence.release();
      return {
        artifactUrl: artifactUrl(request.serverUrl, id, request.artifact.artifactId),
        continuation: { idempotent: true, inputId: firstInput.id, seq: firstInput.seq },
        conversationId: id,
        publication: { status: "published", version: priorArtifact.version },
      };
    }
    // An already-held artifact is exempt: its policy was chosen at
    // creation. Byte conflicts refuse before theme checks.
    if (
      !priorArtifact &&
      declaredTheme(request.artifact.bytes) === "unmanaged" &&
      !markedUnmanaged
    ) {
      host.close();
      closed = true;
      presence.release();
      refuseUnmanaged();
    }
    const written = await host.writeArtifact({
      artifactId: request.artifact.artifactId,
      author: "agent",
      bytes: request.artifact.bytes,
      contentType: "text/html",
      version: request.artifact.version,
    });
    if (written.verdict === "refused") {
      const previous = host.readArtifact(request.artifact.artifactId, request.artifact.version);
      if (
        written.issue !== "artifact-version-exists" ||
        previous?.bytes !== request.artifact.bytes ||
        previous?.author !== "agent" ||
        previous?.contentType !== "text/html"
      )
        throw new HubError(
          "This handoff conflicts with an existing artifact version. Reconcile the request and retry with a fresh creation ID.",
          "E-HUB-02",
          409,
        );
    }
    const accepted = host.acceptInput(
      { id: request.continuation.inputId, text: request.continuation.text, mode: "queue" },
      { completeSettings: request.settings, managed: true },
    );
    if (accepted.verdict === "refused") {
      if (accepted.issue === "E-COMP-06") {
        const receipt = host
          .snapshot()
          .transcript.inputs.find((input) => input.id === request.continuation.inputId);
        if (!receipt || receipt.files || receipt.text !== request.continuation.text)
          throw new HubError(
            receipt?.files
              ? FILE_CONTINUATION_CONFLICT
              : "This continuation ID was used with different text. Use a new input ID.",
            "E-HUB-02",
            409,
          );
        host.close();
        closed = true;
        presence.release();
        return {
          artifactUrl: artifactUrl(request.serverUrl, id, request.artifact.artifactId),
          continuation: { idempotent: true, inputId: receipt.id, seq: receipt.seq },
          conversationId: id,
          publication: { status: "published", version: request.artifact.version },
        };
      }
      throw new HubError(`Continuation input refused: ${accepted.issue}.`, "E-HUB-03", 409);
    }
    host.close();
    closed = true;
    presence.release();
    return {
      artifactUrl: artifactUrl(request.serverUrl, id, request.artifact.artifactId),
      continuation: {
        idempotent: false,
        inputId: accepted.receipt.inputId,
        seq: accepted.receipt.seq,
      },
      conversationId: id,
      publication: { status: "published", version: request.artifact.version },
    };
  } finally {
    if (!closed) {
      host.close();
      presence.release();
    }
  }
}

const artifactUrl = (serverUrl: string, conversationId: string, artifactId: string): string =>
  `${new URL(serverUrl).origin}/c/${encodeURIComponent(conversationId)}/${encodeURIComponent(artifactId)}`;
