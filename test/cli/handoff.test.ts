import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runHandoff } from "../../src/cli/handoff.js";
import { parseHandoffRequest, readHandoffRequest } from "../../src/cli/handoff-request.js";
import { conversations } from "../../src/cli/record-addressing.js";
import { HubError } from "../../src/protocol/hub-errors.js";
import { openWriter } from "../../src/store/conversation-host.js";
import { managedCandidates } from "../../src/store/managed-readiness.js";
import { presenceHeld } from "../../src/store/presence.js";
import { chatUploads } from "../helpers/chat-files.js";

const requestFile = (dir: string, overrides: Record<string, unknown> = {}) => {
  const path = join(dir, "handoff.json");
  writeFileSync(
    path,
    JSON.stringify({
      artifact: {
        artifactId: "walkthrough",
        bytes:
          '<html><head><meta name="lucid-theme" content="adaptive"></head><body><h1>Handoff</h1></body></html>',
        contentType: "text/html",
        version: 1,
      },
      continuation: { inputId: "continue-1", text: "Review this document." },
      creationId: "handoff-roundtrip-1",
      serverUrl: "http://127.0.0.1:17454",
      settings: {
        effort: "high",
        harness: "codex",
        model: "test-model",
        profile: "headless-turn",
      },
      workingDirectory: dir,
      ...overrides,
    }),
  );
  return path;
};

test("handoff round trip: record, artifact, continuation, URL", async () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-handoff-"));
  try {
    const records = join(root, "records");
    const parsed = parseHandoffRequest(await readHandoffRequest(requestFile(root)));
    const result = await runHandoff(parsed, records);
    expect(result.publication.status).toBe("published");
    expect(result.artifactUrl).toBe(
      `http://127.0.0.1:17454/c/${result.conversationId}/walkthrough`,
    );
    expect(result.continuation.inputId).toBe("continue-1");
    const host = openWriter(conversations(records).dirFor(result.conversationId));
    try {
      expect(host.readArtifact("walkthrough", 1)?.bytes).toContain("<h1>Handoff</h1>");
      const inputs = host.snapshot().transcript.inputs;
      expect(inputs.some((input) => input.id === "continue-1")).toBe(true);
      expect(
        managedCandidates(
          conversations(records).dirFor(result.conversationId),
          host.state(),
          host.artifactHeads(),
        ),
      ).toContain("continue-1");
      // The record carries the handoff marker the worker reads to engage
      // the review hold.
      const { readRecordMetadata } = await import("../../src/store/record-identity.js");
      expect(readRecordMetadata(conversations(records).dirFor(result.conversationId)).handoff).toBe(
        true,
      );
    } finally {
      host.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("concurrent handoffs with one creation ID accept only one continuation", async () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-handoff-"));
  try {
    const records = join(root, "records");
    const parsed = parseHandoffRequest(await readHandoffRequest(requestFile(root)));
    const results = await Promise.allSettled(
      ["first", "second"].map((inputId) =>
        runHandoff({ ...parsed, continuation: { ...parsed.continuation, inputId } }, records),
      ),
    );
    const accepted = results.filter((r) => r.status === "fulfilled");
    expect(accepted).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected");
    expect(rejected?.reason).toBeInstanceOf(HubError);
    // A concurrent caller can see a busy record or the completed conflicting input.
    expect(["E-HUB-02", "E-HUB-03"]).toContain(rejected?.reason.code);
    const winner = accepted[0]?.value;
    if (!winner) throw new Error("No handoff succeeded");
    const host = openWriter(conversations(records).dirFor(winner.conversationId));
    try {
      expect(host.snapshot().transcript.inputs.map((input) => input.id)).toEqual([
        winner.continuation.inputId,
      ]);
    } finally {
      host.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an existing conversation accepts a fresh continuation without changing the creation receipt", async () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-handoff-"));
  try {
    const records = join(root, "records");
    const original = parseHandoffRequest(await readHandoffRequest(requestFile(root)));
    const { conversationId } = await runHandoff(original, records);
    const next = parseHandoffRequest(
      await readHandoffRequest(
        requestFile(root, {
          creationId: undefined,
          conversationId,
          artifact: { ...original.artifact, version: 2 },
          continuation: { inputId: "continue-2", text: "Review the revision." },
        }),
      ),
    );
    const second = await runHandoff(next, records);
    expect(second.conversationId).toBe(conversationId);
    expect(second.continuation).toMatchObject({ inputId: "continue-2", idempotent: false });
    expect((await runHandoff(original, records)).continuation.idempotent).toBe(true);
    await expect(runHandoff({ ...original, artifact: next.artifact }, records)).rejects.toThrow(
      "document version",
    );
    await expect(
      runHandoff({ ...original, continuation: next.continuation }, records),
    ).rejects.toThrow("different continuation");
    const host = openWriter(conversations(records).dirFor(conversationId));
    try {
      expect(host.readArtifact("walkthrough", 2)?.bytes).toBe(next.artifact.bytes);
      expect(host.snapshot().transcript.inputs.map((input) => input.id)).toEqual([
        "continue-1",
        "continue-2",
      ]);
    } finally {
      host.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an explicit conversation handoff refuses a reused input ID before publishing", async () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-handoff-"));
  try {
    const records = join(root, "records");
    const original = parseHandoffRequest(await readHandoffRequest(requestFile(root)));
    const { conversationId } = await runHandoff(original, records);
    const existing = parseHandoffRequest(
      await readHandoffRequest(requestFile(root, { creationId: undefined, conversationId })),
    );
    await expect(runHandoff(existing, records)).rejects.toThrow("input-id-reused");
    await expect(
      runHandoff({ ...existing, artifact: { ...existing.artifact, version: 2 } }, records),
    ).rejects.toThrow("input-id-reused");
    const host = openWriter(conversations(records).dirFor(conversationId));
    try {
      expect(host.readArtifact("walkthrough", 2)).toBeNull();
      expect(host.snapshot().transcript.inputs).toHaveLength(1);
    } finally {
      host.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("identical retry returns the same conversation", async () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-handoff-"));
  try {
    const records = join(root, "records");
    const path = requestFile(root);
    const first = await runHandoff(parseHandoffRequest(await readHandoffRequest(path)), records);
    const second = await runHandoff(parseHandoffRequest(await readHandoffRequest(path)), records);
    expect(second.conversationId).toBe(first.conversationId);
    expect(second.artifactUrl).toBe(first.artifactUrl);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("conflicting continuation text on the same input id is refused", async () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-handoff-"));
  try {
    const records = join(root, "records");
    const path = requestFile(root);
    await runHandoff(parseHandoffRequest(await readHandoffRequest(path)), records);
    const conflict = parseHandoffRequest(
      await readHandoffRequest(
        requestFile(root, { continuation: { inputId: "continue-1", text: "Different text." } }),
      ),
    );
    await expect(runHandoff(conflict, records)).rejects.toThrow("different text");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("dispatch runs handoff and prints the URL", async () => {
  const { dispatch } = await import("../../src/cli/dispatch.js");
  const root = mkdtempSync(join(tmpdir(), "lucid-handoff-"));
  try {
    const records = join(root, "records");
    const path = requestFile(root, { creationId: "handoff-dispatch-1" });
    const output: string[] = [];
    await dispatch(["handoff", "--request", path, "--json"], {
      onOutput: (line: string) => output.push(line),
      rootDir: records,
    });
    const result = JSON.parse(output[0] ?? "null");
    expect(result.publication.status).toBe("published");
    expect(result.artifactUrl).toContain("/walkthrough");
    expect(result.continuation.inputId).toBe("continue-1");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a completed handoff stays readable and eligible before attach", async () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-handoff-"));
  try {
    const records = join(root, "records");
    const path = requestFile(root, { creationId: "handoff-adopt-1" });
    const { parseHandoffRequest: parse, readHandoffRequest: read } = await import(
      "../../src/cli/handoff-request.js"
    );
    const first = await runHandoff(parse(await read(path)), records);
    // No source attached yet. A fresh reader sees the artifact and the
    // queued continuation as an ordinary candidate.
    const dir = conversations(records).dirFor(first.conversationId);
    const host = openWriter(dir);
    try {
      expect(host.readArtifact("walkthrough", 1)?.bytes).toContain("<h1>Handoff</h1>");
      expect(managedCandidates(dir, host.state(), host.artifactHeads())).toContain("continue-1");
    } finally {
      host.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("retry with a fresh continuation id is refused E-HUB-02", async () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-handoff-"));
  try {
    const records = join(root, "records");
    const path = requestFile(root, { creationId: "handoff-fresh-id-1" });
    const { parseHandoffRequest: parse, readHandoffRequest: read } = await import(
      "../../src/cli/handoff-request.js"
    );
    await runHandoff(parse(await read(path)), records);
    const retry = parse(
      await read(
        requestFile(root, {
          continuation: { inputId: "continue-2", text: "Other task." },
          creationId: "handoff-fresh-id-1",
        }),
      ),
    );
    const failure = await runHandoff(retry, records).then(
      () => null,
      (cause: unknown) => cause,
    );
    expect(failure).toBeInstanceOf(HubError);
    expect((failure as HubError).code).toBe("E-HUB-02");
    const catalog = conversations(records);
    const ids = [...catalog.list().identities.keys()];
    expect(ids.length).toBe(1);
    const host = openWriter(catalog.dirFor(ids[0] as string));
    try {
      expect(host.snapshot().transcript.inputs.length).toBe(1);
    } finally {
      host.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("retry with differing artifact bytes is refused E-HUB-02", async () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-handoff-"));
  try {
    const records = join(root, "records");
    const path = requestFile(root, { creationId: "handoff-diff-bytes-1" });
    const { parseHandoffRequest: parse, readHandoffRequest: read } = await import(
      "../../src/cli/handoff-request.js"
    );
    await runHandoff(parse(await read(path)), records);
    const retry = parse(
      await read(
        requestFile(root, {
          artifact: {
            artifactId: "walkthrough",
            bytes: "<h1>Changed</h1>",
            contentType: "text/html",
            version: 1,
          },
          creationId: "handoff-diff-bytes-1",
        }),
      ),
    );
    const failure = await runHandoff(retry, records).then(
      () => null,
      (cause: unknown) => cause,
    );
    expect(failure).toBeInstanceOf(HubError);
    expect((failure as HubError).code).toBe("E-HUB-02");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("identical retry appends no second input", async () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-handoff-"));
  try {
    const records = join(root, "records");
    const path = requestFile(root, { creationId: "handoff-nodupe-1" });
    const { parseHandoffRequest: parse, readHandoffRequest: read } = await import(
      "../../src/cli/handoff-request.js"
    );
    const first = await runHandoff(parse(await read(path)), records);
    expect(first.continuation.idempotent).toBe(false);
    const second = await runHandoff(parse(await read(path)), records);
    expect(second.continuation.idempotent).toBe(true);
    expect(second.continuation.seq).toBe(first.continuation.seq);
    const host = openWriter(conversations(records).dirFor(first.conversationId));
    try {
      expect(host.snapshot().transcript.inputs.length).toBe(1);
      expect(presenceHeld(conversations(records).dirFor(first.conversationId))).toBe(false);
    } finally {
      host.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("unmanaged handoff is refused E-HUB-09; nothing is stored", async () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-handoff-theme-"));
  try {
    const records = join(root, "records");
    const { parseHandoffRequest: parse, readHandoffRequest: read } = await import(
      "../../src/cli/handoff-request.js"
    );
    const path = requestFile(root, { creationId: "handoff-unmanaged-1" });
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    raw.artifact = {
      ...(raw.artifact as Record<string, unknown>),
      bytes: "<h1>Fixed light colors, no declaration</h1>",
    };
    writeFileSync(path, JSON.stringify(raw));
    const failure = await runHandoff(parse(await read(path)), records).then(
      () => null,
      (cause: unknown) => cause,
    );
    expect(failure).toMatchObject({ code: "E-HUB-09", status: 400 });
    expect((failure as Error).message).toContain("lucid-theme");
    // Nothing stored: the records root was never created.
    expect(existsSync(records)).toBe(false);
    // The marked request proceeds unchanged.
    raw.theme = "unmanaged";
    raw.creationId = "handoff-marked-1";
    writeFileSync(path, JSON.stringify(raw));
    const marked = await runHandoff(parse(await read(path)), records);
    expect(marked.publication.status).toBe("published");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const [target, change] of [
  ["unpublished version", { version: 2 }],
  ["different document", { artifactId: "other-document" }],
] as const) {
  test(`completed handoff retry refuses a changed target: ${target}`, async () => {
    const root = mkdtempSync(join(tmpdir(), "lucid-handoff-"));
    try {
      const records = join(root, "records");
      const original = parseHandoffRequest(await readHandoffRequest(requestFile(root)));
      const first = await runHandoff(original, records);
      const artifact = { ...original.artifact, ...change };
      const failure = await runHandoff({ ...original, artifact }, records).then(
        () => null,
        (cause: unknown) => cause,
      );
      expect(failure).toBeInstanceOf(HubError);
      expect(failure).toMatchObject({ code: "E-HUB-02" });
      const catalog = conversations(records);
      expect(catalog.list().identities.size).toBe(1);
      const host = openWriter(catalog.dirFor(first.conversationId));
      try {
        expect(host.readArtifact(artifact.artifactId, artifact.version)).toBeNull();
        expect(host.readArtifact("walkthrough", 1)?.bytes).toBe(original.artifact.bytes);
        expect(host.snapshot().transcript.inputs).toHaveLength(1);
      } finally {
        host.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("a retry after an interrupted creation completes the handoff", async () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-handoff-"));
  try {
    const records = join(root, "records");
    const path = requestFile(root, { creationId: "handoff-resume-1" });
    const parsed = parseHandoffRequest(await readHandoffRequest(path));
    // A crash between record creation and the appends: the shell and its
    // receipt exist, but no artifact and no continuation were written.
    const catalog = conversations(records);
    const { createWithReceipt } = await import("../../src/store/creation.js");
    const shell = await createWithReceipt(
      catalog.rootDir,
      "handoff-resume-1",
      { settings: parsed.settings, workingDirectory: parsed.workingDirectory, handoff: true },
      async () => parsed.settings,
      catalog.discoveryIndex,
    );
    const result = await runHandoff(parsed, records);
    expect(result.conversationId).toBe(shell.conversationId);
    expect(result.publication).toEqual({ status: "published", version: 1 });
    expect(result.continuation.idempotent).toBe(false);
    const host = openWriter(catalog.dirFor(result.conversationId));
    try {
      expect(host.readArtifact("walkthrough", 1)?.bytes).toContain("<h1>Handoff</h1>");
      expect(host.snapshot().transcript.inputs.some((input) => input.id === "continue-1")).toBe(
        true,
      );
    } finally {
      host.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a changed-settings retry from a real CLI process fails as JSON, not prose", async () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-handoff-process-"));
  try {
    const records = join(root, "records");
    const entry = resolve(import.meta.dir, "../../src/cli/main.ts");
    const runCli = (request: string) =>
      Bun.spawn([process.execPath, entry, "handoff", "--request", request, "--json"], {
        env: { HOME: root, XDG_CONFIG_HOME: root, LUCID_ROOT: records },
        stdout: "pipe",
        stderr: "pipe",
      });
    const first = runCli(requestFile(root, { creationId: "handoff-process-1" }));
    expect(await first.exited).toBe(0);
    const published = JSON.parse(await new Response(first.stdout).text());
    expect(published.publication.status).toBe("published");
    // Same creation key, changed model: a creation conflict must cross the
    // process boundary as a code an automated caller can match on.
    const changed = requestFile(root, {
      creationId: "handoff-process-1",
      settings: {
        effort: "high",
        harness: "codex",
        model: "changed-model",
        profile: "headless-turn",
      },
    });
    const second = runCli(changed);
    const exit = await second.exited;
    const stderr = await new Response(second.stderr).text();
    expect(exit).toBe(1);
    const failure = JSON.parse(stderr);
    expect(failure.code).toBe("E-HUB-02");
    expect(failure.message).toContain("different choices");
    // The record the first process made is intact: one conversation only.
    const catalog = conversations(records);
    expect([...catalog.list().identities.keys()].length).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test("a file message cannot stand in for an interrupted text-only handoff", async () => {
  const root = mkdtempSync(join(tmpdir(), "lucid-handoff-"));
  try {
    const records = join(root, "records");
    const parsed = parseHandoffRequest(await readHandoffRequest(requestFile(root)));
    const catalog = conversations(records);
    const { createWithReceipt } = await import("../../src/store/creation.js");
    const shell = await createWithReceipt(
      catalog.rootDir,
      String(parsed.creationId),
      { settings: parsed.settings, workingDirectory: parsed.workingDirectory, handoff: true },
      async () => parsed.settings,
      catalog.discoveryIndex,
    );
    const dir = catalog.dirFor(shell.conversationId);
    const host = openWriter(dir);
    try {
      expect((await host.writeArtifact({ ...parsed.artifact, author: "agent" })).verdict).toBe(
        "accepted",
      );
      const { files } = chatUploads(dir);
      const { inputId, text } = parsed.continuation;
      expect(host.acceptInput({ id: inputId, text, mode: "queue", files }).verdict).toBe(
        "accepted",
      );
    } finally {
      host.close();
    }
    await expect(runHandoff(parsed, records)).rejects.toMatchObject({
      code: "E-HUB-02",
      message: expect.stringContaining("files"),
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
