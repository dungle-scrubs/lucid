import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { editorFrame } from "./editor-frame.js";

const scenario = process.argv[2];
const dom = new JSDOM('<div id="root"></div>', {
  url: "http://localhost/c/probe/doc?conversation-panel=open",
  pretendToBeVisual: true,
});
const { window: w } = dom;
for (const key of [
  "window",
  "document",
  "navigator",
  "history",
  "localStorage",
  "sessionStorage",
  "HTMLElement",
  "Element",
  "Node",
  "NodeFilter",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "MutationObserver",
  "CustomEvent",
  "DOMRect",
  "DOMParser",
  "MessageEvent",
  "FileList",
  "Event",
  "KeyboardEvent",
] as const) {
  Object.defineProperty(globalThis, key, { configurable: true, value: w[key] });
}
class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Object.assign(globalThis, {
  IS_REACT_ACT_ENVIRONMENT: true,
  ResizeObserver: Observer,
  IntersectionObserver: Observer,
  getComputedStyle: w.getComputedStyle.bind(w),
  requestAnimationFrame: w.requestAnimationFrame.bind(w),
  cancelAnimationFrame: w.cancelAnimationFrame.bind(w),
});
w.HTMLElement.prototype.scrollTo = () => {};
w.HTMLElement.prototype.scrollIntoView = () => {};
Object.assign(w, {
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
});
let refreshMessages: (() => void) | undefined;
const polls = new Set<() => void>();
Object.assign(w, {
  setInterval(fn: () => void, ms: number) {
    if (ms === 2000) polls.add(fn);
    if (ms === 500) refreshMessages = fn;
    return fn;
  },
  clearInterval(fn: () => void) {
    polls.delete(fn);
  },
});

const download = Promise.withResolvers<void>();
const save = Promise.withResolvers<void>();
const upload = Promise.withResolvers<void>();
const saves: string[] = [];
const inputs: string[] = [];
const chatFile = { hash: "a".repeat(64), bytes: 4, name: "paper.png", contentType: "image/png" };
if (scenario === "chat restored refusal") {
  const id = "restored";
  w.sessionStorage.setItem(
    "lucid:unresolved-input:v1:probe",
    JSON.stringify({
      artifactId: null,
      conversationId: "probe",
      inputId: id,
      version: 2,
      body: JSON.stringify({ id, chat: { text: "Look at this image", files: [chatFile] } }),
    }),
  );
}
const lines: unknown[] = [];
const chatScenario = scenario?.startsWith("chat ");
const initialVersion = scenario === "pick older" || scenario === "pick then type" ? 2 : 1;
let latest = initialVersion;
let requested = false;
Object.assign(globalThis, {
  fetch: async (path: string, opts: RequestInit) => {
    if (path === "/api/session") return Response.json({ token: "fixture" });
    if (path.includes("?approvalRevision")) return Response.json({ lines, status: "idle" });
    if (path.endsWith("/artifacts"))
      return Response.json({
        artifacts: [
          { artifactId: "doc", latest, versions: Array.from({ length: latest }, (_, i) => i + 1) },
        ],
      });
    if (path.endsWith("/save")) {
      saves.push(JSON.parse(String(opts.body)).html);
      await save.promise;
      if (scenario === "refusal" && saves.length === 1)
        return Response.json({ error: "busy" }, { status: 409 });
      return Response.json({ version: ++latest, supersededSince: true });
    }
    if (path.includes("/attachments/"))
      return new Response("data", { headers: { "content-type": "image/png" } });
    if (path.endsWith("/attachments")) {
      await upload.promise;
      if (scenario === "chat failed upload")
        return Response.json({ error: "attachment-too-large" }, { status: 413 });
      if (chatScenario) return Response.json(chatFile);
      return Response.json({
        hash: "a".repeat(64),
        bytes: 4,
        name: "paper.txt",
        contentType: "text/plain",
      });
    }
    if (path.endsWith("/input")) {
      inputs.push(String(opts.body));
      if (chatScenario) {
        const { id, chat, text } = JSON.parse(String(opts.body));
        if (
          (scenario === "chat refusal" || scenario === "chat restored refusal") &&
          inputs.length === 1
        )
          return Response.json(
            { verdict: "refused", inputId: id, error: "This session cannot receive files." },
            { status: 400 },
          );
        if (scenario === "chat retry" && inputs.length === 1) throw Error("Lost response");
        lines.push({
          kind: "human",
          seq: lines.length + 1,
          text: chat?.text ?? text,
          files: chat?.files,
        });
        return Response.json({ verdict: "accepted", inputId: id });
      }
      return Response.json({}, { status: 409 });
    }
    if (/\/doc\/\d+$/.test(path)) {
      const version = Number(path.split("/").pop());
      if (version !== initialVersion) {
        requested = true;
        await download.promise;
      }
      return Response.json({
        artifactId: "doc",
        version,
        contentType: "text/html",
        hash: "a".repeat(64),
        bytes: "<p>first</p><p>second</p>",
      });
    }
    return Response.json({}, { status: 404 });
  },
});
const { act } = await import("react");
const poll = () =>
  act(async () => {
    for (const tick of [...polls]) tick();
  });
const headerSave = () => document.querySelector<HTMLButtonElement>(".saving-bar .primary");
const warning = () => !w.dispatchEvent(new w.Event("beforeunload", { cancelable: true }));
await act(async () => {
  await import("../../src/server/client/app.js");
});
const frame = document.querySelector<HTMLIFrameElement>(".doc-frame");
assert.ok(frame?.contentWindow);
const editor = editorFrame(frame);
async function chatFiles() {
  const live = new Set<string>();
  let count = 0;
  URL.createObjectURL = () => {
    const url = `blob:image-${++count}`;
    live.add(url);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    live.delete(url);
  };
  const input = document.querySelector<HTMLInputElement>('.composer input[type="file"]');
  const box = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]');
  const form = document.querySelector("form.composer");
  assert.ok(input && box && form);
  const file = new w.File(["data"], "paper.png", { type: "image/png" });
  const attach = () =>
    act(async () => {
      Object.defineProperty(input, "files", { value: [file], configurable: true });
      input.dispatchEvent(new w.Event("change", { bubbles: true }));
    });
  const send = () =>
    act(async () => {
      form.dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
    });
  const message = "Look at this image";
  const removeImage = () =>
    act(async () =>
      document.querySelector<HTMLButtonElement>(".attached .imgchip button")?.click(),
    );
  if (scenario === "chat restored refusal") {
    assert.equal(inputs.length, 0);
    assert.match(document.querySelector(".input-recovery")?.textContent ?? "", /paper.png/);
    await act(async () =>
      document.querySelector<HTMLButtonElement>(".input-recovery .primary")?.click(),
    );
    assert.equal(inputs.length, 1);
    assert.equal(box.value, message);
    assert.match(document.querySelector(".attached .imgchip")?.textContent ?? "", /paper.png/);
    await send();
    const retried = JSON.parse(inputs[1] ?? "null");
    assert.notEqual(retried.id, "restored");
    assert.deepEqual(retried.chat, { text: message, files: [chatFile] });
    return;
  }
  if (scenario === "chat warning") {
    assert.ok(!warning());
    await editText(box, message);
    assert.ok(warning(), "warn before losing the text");
    await editText(box, "");
    assert.ok(!warning());
    await attach();
    assert.ok(warning(), "warn while only an upload is pending");
    // Separate picks of the same file can finish at the same time.
    await attach();
    await act(async () => upload.resolve());
    assert.ok(warning(), "warn when only a file is attached");
    assert.equal(live.size, 1);
    await removeImage();
    assert.equal(live.size, 0);
    assert.ok(!warning());
    return;
  }
  await editText(box, message);
  await attach();
  const notice = document.querySelector(".attached [role=status]");
  const tray = document.querySelector(".attached .chat-file-list");
  assert.ok(tray?.querySelector(".uploading"), "Reserve the file tray while uploads are pending");
  assert.ok(tray && notice);
  assert.match(notice.textContent ?? "", /Wait for uploads/);
  const style = document.createElement("style");
  style.textContent = readFileSync("src/server/client/app.css", "utf8");
  document.head.append(style);
  const reserved = getComputedStyle(tray).blockSize;
  assert.ok(
    Number.parseFloat(getComputedStyle(notice).minBlockSize) > 0,
    "Reserve upload status space",
  );
  assert.equal(getComputedStyle(tray).overflowY, "auto", "Allow access to every attached file");
  await send();
  assert.equal(inputs.length, 0, "do not send during upload");
  assert.equal(box.value, message);
  await act(async () => upload.resolve());
  assert.equal(document.querySelector(".attached [role=status]"), notice);
  assert.equal(document.querySelector(".attached .chat-file-list"), tray);
  if (scenario === "chat failed upload") {
    assert.ok(tray?.querySelector(".refused"));
    assert.match(notice?.textContent ?? "", /Dismiss/);
    await send();
    assert.equal(inputs.length, 0);
    assert.equal(box.value, message);
    assert.match(document.querySelector(".attached")?.textContent ?? "", /Dismiss/);
    await act(async () => document.querySelector<HTMLButtonElement>(".refused button")?.click());
    await send();
    assert.equal(JSON.parse(inputs[0] ?? "null").text, message);
    return;
  }
  const imageChip = tray.querySelector(".imgchip");
  assert.ok(imageChip);
  assert.equal(
    reserved,
    getComputedStyle(imageChip).height,
    "Reserve thumbnail height during upload",
  );
  assert.match(notice?.textContent ?? "", /Enter/);
  await attach();
  assert.equal(document.querySelectorAll(".attached .imgchip").length, 1);
  const preview = document.querySelector<HTMLImageElement>(".attached img");
  assert.ok(preview && live.has(preview.src));
  assert.equal(live.size, 1);
  assert.equal(count, 1, "no second thumbnail for an already attached file");
  if (scenario === "chat removal") {
    await removeImage();
    assert.equal(live.size, 0);
    assert.ok(!document.querySelector(".attached"));
    await send();
    assert.equal(inputs.length, 1);
    const body = JSON.parse(inputs[0] ?? "null");
    assert.deepEqual(body, { id: body.id, text: message });
    return;
  }
  if (scenario === "chat files") {
    await act(async () => {
      box.dispatchEvent(
        new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
  } else await send();
  assert.equal(inputs.length, 1);
  const sent = JSON.parse(inputs[0] ?? "null");
  assert.deepEqual(sent, { id: sent.id, chat: { text: message, files: [chatFile] } });
  if (scenario === "chat refusal") {
    assert.equal(box.value, message);
    assert.ok(document.querySelector(".attached .imgchip"));
    assert.match(document.querySelector(".refused")?.textContent ?? "", /cannot receive files/);
    await removeImage();
    await send();
    assert.equal(JSON.parse(inputs[1] ?? "null").text, message);
    assert.equal(live.size, 0);
    return;
  }
  if (scenario === "chat retry") {
    assert.match(document.querySelector(".input-recovery")?.textContent ?? "", /paper.png/);
    assert.ok(box.disabled && input.disabled);
    assert.ok(!document.querySelector(".attached .imgchip button"));
    await act(async () =>
      document.querySelector<HTMLButtonElement>(".input-recovery .primary")?.click(),
    );
    assert.equal(inputs.length, 2);
    assert.equal(inputs[1], inputs[0]);
  }
  assert.equal(live.size, 0);
  assert.ok(!document.querySelector(".attached"));
  assert.equal(box.value, "");
  assert.ok(!warning());
  await act(async () => refreshMessages?.());
  assert.match(document.querySelector(".msg.user")?.textContent ?? "", /Look at this image/);
  assert.match(document.querySelector(".msg.user")?.textContent ?? "", /paper.png/);
  await editText(box, "Next");
  await send();
  const next = JSON.parse(inputs.at(-1) ?? "null");
  assert.deepEqual(next, { id: next.id, text: "Next" });
}
async function editText(box: HTMLTextAreaElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, "value")?.set?.call(box, text);
    box.dispatchEvent(new w.Event("input", { bubbles: true }));
  });
}

const noteBox = () =>
  document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Annotation note text"]');

try {
  if (chatScenario) await chatFiles();
  else if (scenario === "stale follow") {
    // Ask for v2, then save v3 before v2 arrives. The one-time request to
    // leave a selection behind must not carry over to a different version.
    latest = 2;
    await act(async () => editor.selectFirst());
    await poll();
    const follow = document.querySelector<HTMLButtonElement>(".doc-waiting button");
    assert.ok(follow);
    await act(async () => follow.click());
    assert.ok(requested);
    await act(async () => editor.type(0, "first edit"));
    save.resolve();
    await act(async () => headerSave()?.click());
    assert.equal(latest, 3);
    await act(async () => download.resolve());
    await poll();
    assert.ok(
      document.querySelector(".doc-frame") === frame,
      "a stale follow bypassed the selection",
    );
    assert.ok(noteBox());
    await act(async () =>
      document.querySelector<HTMLButtonElement>(".note-pop-actions .ghost")?.click(),
    );
    await poll();
    assert.equal(document.querySelector(".doc-frame")?.getAttribute("title"), "doc v3");
  } else if (scenario === "note during discard") {
    latest = 2;
    await act(async () => editor.type(0, "first edit"));
    await poll();
    const show = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "Show v2",
    );
    assert.ok(show);
    await act(async () => show.click());
    const discard = document.querySelector<HTMLButtonElement>(".dialog .go");
    assert.ok(discard);
    await act(async () => editor.selectFirst());
    const box = noteBox();
    assert.ok(box);
    await editText(box, "keep this");
    await act(async () => discard.click());
    assert.ok(!document.querySelector(".dialog"));
    assert.equal(noteBox()?.value, "keep this");
    assert.ok(headerSave(), "a refused switch must keep the document editable");
    await act(async () => show.click());
    assert.ok(!document.querySelector(".dialog"));
    assert.match(document.querySelector(".guidance.warn")?.textContent ?? "", /Add or cancel/);
    await act(async () => headerSave()?.click());
    assert.match(saves[0] ?? "", /first edit/);
  } else if (
    scenario === "show newest" ||
    scenario === "pick older" ||
    scenario === "pick then type" ||
    scenario === "empty click" ||
    scenario === "cancel" ||
    scenario === "late upload" ||
    scenario === "change during capture" ||
    scenario === "scroll during capture" ||
    scenario === "cancel during capture"
  ) {
    const select = (id: string) =>
      act(async () => {
        w.dispatchEvent(
          new w.MessageEvent("message", {
            source: frame.contentWindow,
            data: {
              source: "lucid-artifact",
              artifactId: "doc",
              version: initialVersion,
              kind: "selection",
              ids: id ? [id] : [],
              rect: { x: 10, y: 10, width: 60, height: 15 },
            },
          }),
        );
      });
    const switchVersion = () =>
      act(async () => {
        if (scenario === "show newest") {
          const button = document.querySelector<HTMLButtonElement>(".doc-waiting button");
          assert.ok(button);
          button.click();
        } else {
          const picker = document.querySelector<HTMLSelectElement>('select[aria-label="Version"]');
          assert.ok(picker);
          picker.value = "1";
          picker.dispatchEvent(new w.Event("change", { bubbles: true }));
        }
      });
    if (scenario === "pick then type") {
      await switchVersion();
      assert.ok(requested);
    }
    if (scenario === "scroll during capture") await act(async () => editor.selectFirst());
    else await select("e1");
    const empty = warning();
    const attach = () =>
      act(async () => {
        const input = document.querySelector<HTMLInputElement>(".note-pop-actions input");
        assert.ok(input);
        Object.defineProperty(input, "files", {
          value: [new w.File(["note"], "paper.txt", { type: "text/plain" })],
        });
        input.dispatchEvent(new w.Event("change", { bubbles: true }));
      });
    const cancel = () =>
      act(async () =>
        document.querySelector<HTMLButtonElement>(".note-pop-actions .ghost")?.click(),
      );
    const add = () =>
      act(async () =>
        document.querySelector<HTMLButtonElement>(".note-pop-actions .primary")?.click(),
      );
    if (scenario === "empty click") {
      await attach();
      await select("");
      assert.ok(document.querySelector(".attached.in-note")?.textContent?.includes("paper.txt"));
      await cancel();
      await act(async () => upload.resolve());
      assert.ok(!warning());
    } else if (
      scenario === "show newest" ||
      scenario === "pick older" ||
      scenario === "pick then type"
    ) {
      if (scenario === "show newest") {
        latest = 2;
        await poll();
      }
      if (scenario === "pick then type") {
        const box = noteBox();
        assert.ok(box);
        await editText(box, "keep this");
      } else {
        if (scenario === "show newest") {
          upload.resolve();
          download.resolve();
        }
        await attach();
        await switchVersion();
        assert.match(document.querySelector(".guidance.warn")?.textContent ?? "", /Add or cancel/);
      }
      await act(async () => download.resolve());
      await poll();
      await act(async () => upload.resolve());
      assert.ok(document.querySelector(".doc-frame") === frame);
      assert.ok(warning());
      if (scenario === "pick then type") assert.equal(noteBox()?.value, "keep this");
      else
        assert.ok(document.querySelector(".attached.in-note")?.textContent?.includes("paper.txt"));
      await cancel();
      assert.ok(!warning());
      await switchVersion();
      await poll();
      assert.equal(
        document.querySelector(".doc-frame")?.getAttribute("title"),
        initialVersion === 1 ? "doc v2" : "doc v1",
      );
    } else {
      const capture = scenario.endsWith("during capture");
      if (!capture) {
        if (scenario === "cancel") upload.resolve();
        await attach();
        assert.ok(document.querySelector(".attached.in-note")?.textContent?.includes("paper.txt"));
      }
      const uploadingOrAttached = warning();
      if (!capture) await cancel();
      const canceled = warning();
      if (!capture) await select("e2");
      await act(async () => upload.resolve());
      const box = noteBox();
      assert.ok(box);
      await editText(box, "second note");
      const typed = warning();
      if (capture) {
        // Hold the frame's capture request until the user has changed the draft.
        const source = frame.contentWindow;
        assert.ok(source);
        const post = source.postMessage;
        let resume: (() => void) | undefined;
        source.postMessage = (data) => {
          if (data.kind === "capture") resume = () => post(data, "*");
          else post(data, "*");
        };
        await add();
        assert.ok(resume);
        if (scenario === "cancel during capture") await cancel();
        else if (scenario === "scroll during capture") await act(async () => editor.scroll());
        else await attach();
        source.postMessage = post;
        await act(async () => resume?.());
        if (scenario === "change during capture") {
          assert.ok(
            document.querySelector(".attached.in-note")?.textContent?.includes("paper.txt"),
          );
          assert.match(document.querySelector(".attached.in-note")?.textContent ?? "", /Review it/);
          assert.equal(box.value, "second note");
          await add();
        }
      } else await add();
      const queued = warning();
      await act(async () => {
        w.dispatchEvent(
          new w.KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }),
        );
      });
      if (scenario === "cancel during capture") {
        assert.equal(inputs.length, 0);
        assert.equal(warning(), false);
      } else {
        assert.equal(inputs.length, 1);
        assert.match(inputs[0] ?? "", /second note/);
        assert.equal(inputs[0]?.includes("paper.txt"), scenario === "change during capture");
        if (!capture)
          assert.deepEqual(
            { empty, uploadingOrAttached, canceled, typed, queued },
            { empty: false, uploadingOrAttached: true, canceled: false, typed: true, queued: true },
          );
      }
    }
  } else {
    latest = 2;
    const settled = scenario === "settled save";
    const slowDownload = scenario === "late version" || settled;
    if (scenario === "download" || slowDownload) {
      await poll();
      assert.ok(requested);
    }
    await act(async () => editor.type(0, "first edit"));
    assert.ok(warning());
    if (scenario === "download") {
      await act(async () => download.resolve());
    } else {
      await poll();
      const button = headerSave();
      assert.ok(button);
      await act(async () => {
        button.click();
        if (scenario === "two buttons") {
          const other = Array.from(document.querySelectorAll("button")).find((b) =>
            b.textContent?.startsWith("Save mine"),
          );
          assert.ok(other);
          other.click();
        }
      });
      assert.equal(saves.length, 1);
      assert.match(saves[0] ?? "", /first edit/);
      if (scenario === "two buttons" || scenario === "refusal") {
        const other = Array.from(document.querySelectorAll("button")).find((b) =>
          b.textContent?.startsWith("Save mine"),
        );
        assert.ok(other);
        assert.ok(button.disabled && other.disabled);
        await act(async () => other.click());
        assert.equal(saves.length, 1);
      } else if (!settled) {
        await act(async () => editor.type(scenario === "same block" ? 0 : 1, "later edit"));
      }
      await act(async () => save.resolve());
      if (scenario === "refusal") {
        assert.ok(warning());
        const retry = Array.from(document.querySelectorAll("button")).find((b) =>
          b.textContent?.startsWith("Save mine"),
        );
        assert.ok(retry && !retry.disabled && !button.disabled);
        await act(async () => retry.click());
        assert.equal(saves.length, 2);
      } else if (scenario !== "two buttons" && !settled) {
        assert.equal(headerSave()?.textContent, "Save as v4");
        assert.match(document.querySelector(".saving-clause")?.textContent ?? "", /v3 available/);
        assert.match(document.querySelector(".note-actions")?.textContent ?? "", /Saved as v3/);
      }
      await act(async () => download.resolve());
      if (settled) {
        assert.ok(
          document.querySelector(".doc-frame") === frame,
          "v2 replaced the settled v3 save",
        );
        assert.match(document.querySelector(".note-actions")?.textContent ?? "", /saved as v3/);
      } else if (slowDownload) assert.equal(headerSave()?.textContent, "Save as v4");
      await poll();
    }
    if (scenario === "two buttons" || scenario === "refusal" || settled) {
      assert.equal(warning(), false);
      assert.equal(document.querySelector(".doc-frame")?.getAttribute("title"), "doc v3");
    } else {
      assert.equal(document.querySelector(".doc-frame") === frame, true);
      assert.ok(warning());
      assert.equal(headerSave()?.disabled, false);
      await act(async () => headerSave()?.click());
      assert.match(saves.at(-1) ?? "", scenario === "download" ? /first edit/ : /later edit/);
      if (scenario === "same block") {
        assert.equal(latest, 4);
        await act(async () => editor.type(0, "third edit"));
        const checkVersion = (available: number) => {
          assert.equal(headerSave()?.textContent, `Save as v${available + 1}`);
          const buttons = Array.from(document.querySelectorAll("button"), (b) => b.textContent);
          assert.ok(buttons.includes(`Save mine as v${available + 1}`));
          assert.ok(buttons.includes(`Show v${available}`));
          assert.ok(
            document
              .querySelector(".saving-clause")
              ?.textContent?.includes(`v${available} available`),
          );
          assert.ok(warning());
          assert.equal(document.querySelector(".doc-frame"), frame);
        };
        checkVersion(4);
        latest = 6;
        await poll();
        checkVersion(6);
        await act(async () => headerSave()?.click());
        assert.match(saves.at(-1) ?? "", /third edit/);
        assert.equal(latest, 7);
      }
    }
  }
} finally {
  editor.close();
  w.close();
}
// Let rejections from the last interaction surface before stopping background timers.
await new Promise<void>((resolve) => setImmediate(resolve));
process.exit(0);
