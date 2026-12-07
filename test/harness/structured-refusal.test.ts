/**
 * HCN 0.10.5 answers an inspection refusal under --json with one failure
 * event (RFC 36 section 3). Lucid names the issue and, for config-invalid,
 * the setting and which file holds it, never HCN's message or any value.
 * The sequences are composed inline from hcn's documented shape; no
 * recording shows a config refusal.
 */
import { expect, test } from "bun:test";
import { refusalDetail } from "../../src/harness/compatibility.js";
import { createHcnRunner } from "../../src/harness/hcn-runner.js";
import { FakeHcnProcess, fakeSpawner } from "./fakes.js";

const SECRET = "/Users/someone/secret-value";
const configRefusal = (configKey: string | null, configScope: "user" | "project" | null) => {
  const failure = {
    class: "rejected",
    retryable: false,
    message: `Request rejected (config error: config key "claudeConfigDir" ${SECRET}) - change options or harness`,
    issue: "config-invalid",
    configKey,
    configScope,
  };
  const proc = new FakeHcnProcess();
  proc.emit({ kind: "failure", ...failure });
  proc.emit({ kind: "done", exitCode: null, cause: "failed", failure });
  proc.exit(2);
  return proc;
};
const runner = (procs: FakeHcnProcess[]) =>
  createHcnRunner({ bin: "/hcn", spawn: fakeSpawner(procs).spawn });
const diagnosticOf = async (work: Promise<unknown>) => {
  const error = await work.then(
    () => undefined,
    (e: unknown) => e as { diagnostic?: { code: string; message: string } },
  );
  if (!error?.diagnostic) throw new Error("expected a diagnostic");
  return error.diagnostic;
};

test("a broken HCN configuration names its setting and file, never the value", async () => {
  const diagnostic = await diagnosticOf(
    runner([configRefusal("claudeConfigDir", "user")]).inspect("claude"),
  );
  expect(diagnostic.code).toBe("inspection-unavailable");
  expect(diagnostic.message).toContain('the setting "claudeConfigDir"');
  expect(diagnostic.message).toContain("HCN's user configuration file");
  expect(diagnostic.message).not.toContain(SECRET);
  expect(diagnostic.message).not.toContain("Request rejected");
});

test("the settings check and capabilities explain the same refusal", async () => {
  const r = runner([configRefusal("toolMap.pi.web-search", "project"), configRefusal(null, null)]);
  expect((await diagnosticOf(r.inspect("claude", { model: "opus" }))).message).toContain(
    '"toolMap.pi.web-search" in the project\'s .hcn/config.json',
  );
  expect((await diagnosticOf(r.capabilities("claude", "opus", "headless-turn"))).message).toContain(
    "HCN could not read its configuration",
  );
});

test("a key that is not a plain key path is not echoed", () => {
  expect(
    refusalDetail({ issue: "config-invalid", configKey: 'x" injected', configScope: "user" }),
  ).toBe(
    "HCN refused its own configuration: a setting in HCN's user configuration file (config.json in HCN's configuration folder) is invalid; fix or remove it (config-invalid)",
  );
});

test("other refusals keep their issue explanation", () => {
  expect(refusalDetail({ issue: "no-session-mode" })).toContain("no-session-mode");
  expect(refusalDetail({ issue: "unknown-model", message: "nope" })).toBe(
    "HCN refused this selection (unknown-model)",
  );
});
