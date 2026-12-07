/**
 * Live confirmation for RFC 36: the real Claude Code SessionStart hook, run
 * by the built binary under a PATH with no Node, against a throwaway record
 * root and configuration folder.
 *
 *   1. No node on PATH and no node_path: the hook registers nothing, prints a
 *      systemMessage naming the missing Node, and leaves a failure note. A
 *      publish from the same session then reports `registration-failed`, a
 *      retryable failure, not the terminal headless fallback.
 *   2. node_path set: the same hook registers the session and prints nothing.
 *
 * Run it from inside a live Claude Code session (the hook proves ownership
 * by finding the Claude Code process among its ancestors), after
 * `bun run build`:
 *
 *   bun scripts/smoke-registration-env.ts [--node /path/to/node]
 *
 * Without --node it uses the `node` the current PATH finds. Exit code 0 means
 * every expectation held.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const binary = resolve(import.meta.dir, "..", "dist", "lucid");
const nodeFlag = process.argv.indexOf("--node");
const node = nodeFlag === -1 ? Bun.which("node") : process.argv[nodeFlag + 1];
const claude = Bun.which("claude");
const sessionId = process.env.CLAUDE_CODE_SESSION_ID;

const fail = (message: string): never => {
  console.error(`FAIL: ${message}`);
  process.exit(1);
};
if (!existsSync(binary)) fail(`${binary} is missing. Run bun run build first.`);
if (!node) fail("No Node found. Pass --node /path/to/node.");
if (!claude) fail("No claude executable on PATH.");
if (!sessionId) fail("CLAUDE_CODE_SESSION_ID is unset. Run this from inside Claude Code.");

const work = mkdtempSync(join(tmpdir(), "lucid-smoke-registration-"));
const results: string[] = [];
const check = (ok: boolean, label: string): void => {
  results.push(`${ok ? "ok  " : "FAIL"} ${label}`);
};
try {
  // A PATH that finds claude and the system tools, and no node.
  const bin = join(work, "bin");
  mkdirSync(bin);
  symlinkSync(claude as string, join(bin, "claude"));
  const path = `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`;
  if (spawnSync("/bin/sh", ["-c", "command -v node"], { env: { PATH: path } }).status === 0)
    fail("The isolated PATH still finds node.");

  const run = (
    args: readonly string[],
    root: string,
    xdg: string,
    input: string,
    extra: Record<string, string> = {},
  ) =>
    spawnSync(binary, args, {
      cwd: resolve(import.meta.dir, ".."),
      encoding: "utf8",
      env: {
        HOME: process.env.HOME ?? "",
        USER: process.env.USER ?? "",
        PATH: path,
        XDG_CONFIG_HOME: xdg,
        LUCID_ROOT: root,
        ...extra,
      },
      input,
    });
  const sessionStart = JSON.stringify({
    hook_event_name: "SessionStart",
    source: "startup",
    session_id: sessionId,
    cwd: resolve(import.meta.dir, ".."),
  });
  const registrations = (root: string): string[] => {
    try {
      return readdirSync(join(root, ".registrations")).filter((n) =>
        /^[0-9a-f]{64}\.json$/.test(n),
      );
    } catch {
      return [];
    }
  };
  const notes = (root: string): string[] => {
    try {
      return readdirSync(join(root, ".registrations", "failures"));
    } catch {
      return [];
    }
  };

  // 1. No Node anywhere.
  const rootA = join(work, "records-a");
  const xdgA = join(work, "config-a");
  mkdirSync(rootA);
  mkdirSync(join(xdgA, "lucid"), { recursive: true });
  const hookA = run(["_claude-hook", "--root", rootA], rootA, xdgA, sessionStart);
  let systemMessage = "";
  try {
    systemMessage = String(
      (JSON.parse(hookA.stdout.trim().split("\n").at(-1) ?? "{}") as { systemMessage?: unknown })
        .systemMessage ?? "",
    );
  } catch {
    /* Reported by the check below. */
  }
  check(hookA.status === 0, "without Node the hook exits 0 (the session continues)");
  check(registrations(rootA).length === 0, "without Node nothing is registered");
  check(notes(rootA).length === 1, "without Node a failure note is written");
  check(/Node/.test(systemMessage), `the systemMessage names Node: ${systemMessage}`);

  const request = join(work, "request.json");
  await Bun.write(
    request,
    JSON.stringify({
      creationId: "smoke-registration-env",
      workingDirectory: resolve(import.meta.dir, ".."),
      serverUrl: "http://127.0.0.1:9/",
      artifact: {
        artifactId: "smoke",
        bytes: "<!doctype html><title>smoke</title><p>smoke</p>",
        contentType: "text/html",
        version: 1,
      },
    }),
  );
  const publish = run(
    ["artifact", "publish", "--request", request, "--allow-unmanaged", "--json"],
    rootA,
    xdgA,
    "",
    { CLAUDE_CODE_SESSION_ID: sessionId as string },
  );
  let connection: { reason?: string | null; message?: string; state?: string } = {};
  try {
    connection =
      (JSON.parse(publish.stdout) as { connection?: typeof connection }).connection ?? {};
  } catch {
    /* Reported by the checks below. */
  }
  const { message, reason, state } = connection;
  check(publish.status === 0, "the publication itself succeeds");
  check(
    message?.includes("failed when it started") === true && /Node/.test(message),
    `the publish explains the failed start: ${message ?? publish.stdout.slice(0, 300)} (reason ${reason})`,
  );
  check(state !== "headless-fallback", `no terminal headless fallback (state ${state})`);

  // 2. node_path set: the same hook registers.
  const rootB = join(work, "records-b");
  const xdgB = join(work, "config-b");
  mkdirSync(rootB);
  mkdirSync(join(xdgB, "lucid"), { recursive: true });
  await Bun.write(join(xdgB, "lucid", "config.toml"), `version = 1\nnode_path = "${node}"\n`);
  const hookB = run(["_claude-hook", "--root", rootB], rootB, xdgB, sessionStart);
  check(hookB.status === 0, "with node_path the hook exits 0");
  check(registrations(rootB).length === 1, "with node_path the session registers");
  check(hookB.stdout.trim() === "", "with node_path the hook prints nothing");
  check(notes(rootB).length === 0, "with node_path no failure note is left");
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(results.join("\n"));
process.exit(results.every((line) => line.startsWith("ok")) ? 0 : 1);
