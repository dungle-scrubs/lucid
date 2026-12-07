/**
 * HCN that never started is named as such (RFC 36 section 2), from Lucid's
 * own facts: a reported spawn errno, or a nonzero exit before any stdout.
 * Raw stderr never becomes a detail, and a run Lucid stopped itself is not
 * a launch failure.
 */
import { expect, test } from "bun:test";
import type { HcnInstallation } from "../../src/harness/compatibility.js";
import { createHcnRunner } from "../../src/harness/hcn-runner.js";
import { nodeHarnessDeps, nodeSpawnHcn } from "../../src/harness/node-deps.js";
import { HarnessSpawnError } from "../../src/harness/runner.js";
import { FakeHcnProcess, fakeSpawner } from "./fakes.js";

const installation: HcnInstallation = {
  lookupRoot: "/checkout",
  path: "/checkout/node_modules/hcn/dist/cli.js",
  source: "node_modules(cwd)",
  interpreter: { path: "/opt/node", source: "config" },
};

/** A process that exits with `code` and prints only to stderr. */
const silentExit = (code: number, spawnError: string | null = null): FakeHcnProcess => {
  const proc = new FakeHcnProcess();
  Object.assign(proc, { spawnError: Promise.resolve(spawnError) });
  proc.stderrChannel.push("env: node: No such file or directory\n");
  proc.exit(code);
  return proc;
};

const runnerFor = (procs: FakeHcnProcess[]) =>
  createHcnRunner({ bin: "/hcn", installation, spawn: fakeSpawner(procs).spawn });

const launchError = async (work: () => Promise<unknown>): Promise<HarnessSpawnError> => {
  try {
    await work();
  } catch (error) {
    if (error instanceof HarnessSpawnError) return error;
    throw error;
  }
  throw new Error("expected a launch failure");
};

test("inspection that exits before any output is a launch failure, never stderr", async () => {
  const error = await launchError(() => runnerFor([silentExit(127)]).inspect("claude"));
  expect(error.diagnostic).toMatchObject({
    code: "hcn-launch-failed",
    origin: "selection-check",
    scope: "runtime",
    hcn: { interpreter: { path: "/opt/node", source: "config" } },
  });
  expect(error.diagnostic?.message).toContain("exited with code 127 before writing any output");
  expect(JSON.stringify(error.diagnostic)).not.toContain("No such file");
});

test("a reported spawn errno names the interpreter that could not run", async () => {
  const error = await launchError(() =>
    runnerFor([silentExit(1, "EACCES")]).inspect("claude", { model: "opus" }),
  );
  expect(error.diagnostic?.message).toContain("/opt/node could not be executed (EACCES)");
  expect(error.diagnostic?.harness).toEqual({ name: "claude", path: null });
});

test("capabilities and a settings check report the same launch failure", async () => {
  const runner = runnerFor([silentExit(2), silentExit(2)]);
  expect(
    (await launchError(() => runner.capabilities("claude", "opus", "headless-turn"))).diagnostic
      ?.code,
  ).toBe("hcn-launch-failed");
  expect(
    (await launchError(() => runner.inspect("claude", { model: "opus" }))).diagnostic?.code,
  ).toBe("hcn-launch-failed");
});

test("a structured refusal keeps its own classification", async () => {
  const proc = new FakeHcnProcess();
  proc.emit({ v: 1, kind: "failure", class: "rejected", issue: "no-session-mode", message: "x" });
  proc.exit(2);
  const error = await runnerFor([proc])
    .inspect("claude", { model: "opus" })
    .then(
      () => undefined,
      (e: unknown) => e as { diagnostic?: { code: string } },
    );
  expect(error?.diagnostic?.code).toBe("selection-unsupported");
});

test("a live model list still degrades to nothing", async () => {
  expect(await runnerFor([silentExit(2)]).listModels?.("claude")).toEqual([]);
});

test("a turn whose HCN never started throws instead of ending quietly", async () => {
  const runner = runnerFor([silentExit(127)]);
  const error = await launchError(() =>
    Array.fromAsync(runner.streamTurn({ harness: "claude", prompt: "hi", turnId: "t1" })),
  );
  expect(error.diagnostic).toMatchObject({ code: "hcn-launch-failed", origin: "execution-check" });
});

test("a turn Lucid stopped is not a launch failure, even though the supervisor exits 1", async () => {
  const proc = new FakeHcnProcess();
  Object.assign(proc, { kill: () => proc.exit(1) });
  const controller = new AbortController();
  const runner = createHcnRunner({
    bin: "/hcn",
    installation,
    refusalGraceMs: 1,
    spawn: fakeSpawner([proc]).spawn,
  });
  const turn = runner.streamTurn({
    harness: "claude",
    prompt: "hi",
    turnId: "t1",
    signal: controller.signal,
  });
  const reading = Array.fromAsync(turn);
  controller.abort();
  expect(await reading).toEqual([]);
});

test("a session whose HCN never started refuses the open with the diagnostic", async () => {
  const error = await launchError(() =>
    runnerFor([silentExit(127)]).openSession({ harness: "claude", sessionId: "s1" }),
  );
  expect(error.diagnostic).toMatchObject({
    code: "hcn-launch-failed",
    origin: "session-handshake",
  });
});

test("context accounting carries the launch diagnostic on its unavailable result", async () => {
  const result = await runnerFor([silentExit(127)]).countContext?.({
    harness: "claude",
    model: "opus",
    profile: "headless-turn",
    prompt: "hi",
  });
  expect(result).toMatchObject({
    status: "unavailable",
    reason: "transport",
    diagnostic: { code: "hcn-launch-failed" },
  });
});

test("a missing executable is reported by errno, supervised and not", async () => {
  const missing = "/nonexistent/lucid-test/hcn";
  for (const proc of [
    nodeSpawnHcn([missing, "inspect"], {}),
    nodeHarnessDeps(undefined, { env: missing }).spawn([missing, "inspect"], {}),
  ]) {
    try {
      proc.endInput();
      await proc.exited;
      expect(await proc.spawnError).toBe("ENOENT");
    } finally {
      proc.disposeOutput();
    }
  }
});

test("a process that ran reports no spawn error", async () => {
  const proc = nodeHarnessDeps(undefined, { env: process.execPath }).spawn(
    [process.execPath, "-e", "0"],
    {},
  );
  try {
    proc.endInput();
    for await (const _ of proc.stdout) {
    }
    expect(await proc.exited).toBe(0);
    expect(await proc.spawnError).toBeNull();
  } finally {
    proc.disposeOutput();
  }
});

test("a failed prompt write does not hide a launch failure", async () => {
  const proc = new FakeHcnProcess();
  Object.assign(proc, {
    inputError: Promise.resolve(),
    spawnError: Promise.resolve(null),
    kill: () => {},
  });
  const runner = createHcnRunner({
    bin: "/hcn",
    installation,
    refusalGraceMs: 1,
    spawn: fakeSpawner([proc]).spawn,
  });
  const turn = runner.streamTurn({ harness: "claude", prompt: "hi", turnId: "t1" });
  proc.exit(127);
  const error = await launchError(() => Array.fromAsync(turn));
  expect(error.diagnostic?.code).toBe("hcn-launch-failed");
});

test("an unsupervised spawn of a missing HCN is a launch failure in every operation", async () => {
  const runner = createHcnRunner({
    bin: "/nonexistent/lucid-test/hcn",
    installation: { lookupRoot: null, path: "/nonexistent/lucid-test/hcn", source: "env" },
    refusalGraceMs: 1,
    spawn: nodeSpawnHcn,
  });
  const failures = [
    await launchError(() => runner.inspect("claude")),
    await launchError(() => runner.capabilities("claude", "opus", "headless-turn")),
    await launchError(() =>
      Array.fromAsync(runner.streamTurn({ harness: "claude", prompt: "hi", turnId: "t1" })),
    ),
    await launchError(() => runner.openSession({ harness: "claude", sessionId: "s1" })),
  ];
  for (const failure of failures) {
    expect(failure.diagnostic?.code).toBe("hcn-launch-failed");
    expect(failure.diagnostic?.message).toContain("(ENOENT)");
  }
  expect(
    await runner.countContext?.({
      harness: "claude",
      model: "opus",
      profile: "headless-turn",
      prompt: "hi",
    }),
  ).toMatchObject({ status: "unavailable", diagnostic: { code: "hcn-launch-failed" } });
});

test("accounting whose input pipe broke still reports the launch failure", async () => {
  const proc = new FakeHcnProcess();
  Object.assign(proc, { inputError: Promise.resolve(), spawnError: Promise.resolve(null) });
  setTimeout(() => proc.exit(127), 10);
  const result = await runnerFor([proc]).countContext?.({
    harness: "claude",
    model: "opus",
    profile: "headless-turn",
    prompt: "hi",
  });
  expect(result).toMatchObject({
    status: "unavailable",
    reason: "transport",
    diagnostic: { code: "hcn-launch-failed" },
  });
});
