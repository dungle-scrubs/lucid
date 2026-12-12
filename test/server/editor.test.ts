import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";

const bundle = await Bun.build({
  entrypoints: ["./test/helpers/editor.ts"],
  target: "node",
  external: ["jsdom"],
});
if (!bundle.success || !bundle.outputs[0]) throw new AggregateError(bundle.logs);
const input = await bundle.outputs[0].text();

// The app mounts on import. Each case needs a new page and React's browser globals.
for (const scenario of [
  "download",
  "same block",
  "second block",
  "two buttons",
  "refusal",
  "cancel",
  "late upload",
  "change during capture",
  "cancel during capture",
  "late version",
  "settled save",
  "chat files",
  "chat warning",
  "chat removal",
  "chat refusal",
  "chat restored refusal",
  "chat failed upload",
  "chat retry",
  "scroll during capture",
  "show newest",
  "stale follow",
  "note during discard",
  "pick older",
  "empty click",
  "pick then type",
]) {
  test(`mounted editor: ${scenario}`, () => {
    const result = spawnSync("node", ["--input-type=module", "-", scenario], {
      encoding: "utf8",
      input,
    });
    expect(result.status, result.stderr.slice(-1200)).toBe(0);
  });
}
