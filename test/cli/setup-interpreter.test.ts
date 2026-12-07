/**
 * Setup says which Node its hooks will use to run HCN, and the exact
 * node_path line to add when that choice will not survive another launcher
 * or an upgrade (RFC 36 section 7). It never writes the configuration file.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  interpreterAdvice,
  type SetupInterpreter,
  setupInterpreter,
  stableNodePath,
  withInterpreter,
} from "../../src/cli/setup-interpreter.js";
import type { HcnBinLookup } from "../../src/harness/node-deps.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lucid-setup-interpreter-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const CONFIG = "/home/me/.config/lucid/config.toml";
const packageLocal = (extra: Partial<SetupInterpreter>): SetupInterpreter => ({
  path: "/usr/local/bin/node",
  source: "config",
  stable: true,
  hcnSource: "node_modules(cwd)",
  ...extra,
});

test("versioned install folders are not stable; shims, links and system paths are", () => {
  expect(stableNodePath("/u/.local/share/mise/installs/node/24.22.2/bin/node")).toBe(false);
  expect(stableNodePath("/opt/homebrew/Cellar/node/24.1.0/bin/node")).toBe(false);
  expect(stableNodePath("/u/.nvm/versions/node/v24.1.0/bin/node")).toBe(false);
  expect(stableNodePath("/u/.local/share/mise/installs/node/lts/bin/node")).toBe(true);
  expect(stableNodePath("/u/.local/share/mise/shims/node")).toBe(true);
  expect(stableNodePath("/opt/homebrew/bin/node")).toBe(true);
});

test("a configured, stable Node is reported without a warning", () => {
  const advice = interpreterAdvice(packageLocal({}), "claude-cli", CONFIG);
  expect(advice).toBe("Lucid will run HCN with /usr/local/bin/node (from node_path).");
});

test("Node found only on this shell's PATH gets the exact line to add", () => {
  const advice = interpreterAdvice(packageLocal({ source: "path" }), "codex-cli", CONFIG);
  expect(advice).toStartWith("Warning:");
  expect(advice).toContain(`Add this line to ${CONFIG}: node_path = "/usr/local/bin/node"`);
});

test("no Node at all says sessions cannot register", () => {
  const advice = interpreterAdvice(
    packageLocal({ path: null, source: null, stable: false }),
    "claude-cli",
    CONFIG,
  );
  expect(advice).toContain("found no Node");
  expect(advice).toContain('node_path = "/absolute/path/to/node"');
});

test("a versioned Node suggests the stable link beside it when one exists", () => {
  const versioned = "/u/.local/share/mise/installs/node/24.22.2/bin/node";
  const lts = "/u/.local/share/mise/installs/node/lts/bin/node";
  const advice = interpreterAdvice(
    packageLocal({ path: versioned, source: "path", stable: false }),
    "claude-cli",
    CONFIG,
    (path) => path === lts,
  );
  expect(advice).toContain(`node_path = "${lts}"`);
  expect(
    interpreterAdvice(
      packageLocal({ path: versioned, source: "path", stable: false }),
      "claude-cli",
      CONFIG,
      () => false,
    ),
  ).toContain("survives upgrades");
});

test("an HCN from LUCID_HCN or PATH says node_path does not apply", () => {
  for (const hcnSource of ["env", "path"])
    expect(interpreterAdvice(packageLocal({ hcnSource }), "claude-cli", CONFIG)).toContain(
      "node_path does not apply",
    );
});

test("Pi is told Node serves headless continuation, not registration", () => {
  expect(interpreterAdvice(packageLocal({}), "pi-cli", CONFIG)).toContain(
    "not session registration",
  );
});

test("the report reads the injected lookup and setup leaves the config file alone", () => {
  const bin = join(root, "bin");
  mkdirSync(bin);
  const node = join(bin, "node");
  writeFileSync(node, "#!/bin/sh\n");
  chmodSync(node, 0o755);
  const pkg = join(root, "work", "node_modules", "@dungle-scrubs", "harness-cli-normalizer");
  mkdirSync(join(pkg, "dist"), { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ bin: { hcn: "dist/cli.js" } }));
  writeFileSync(join(pkg, "dist", "cli.js"), "");
  const lookup: HcnBinLookup = {
    env: "",
    nodeEnv: "",
    moduleDir: join(root, "embedded", "src", "harness"),
    cwd: join(root, "work"),
    configLocation: { home: root, xdgConfigHome: join(root, "xdg") },
    which: () => node,
  };
  expect(setupInterpreter(lookup)).toEqual({
    path: node,
    source: "path",
    stable: true,
    hcnSource: "node_modules(cwd)",
  });
  const installed = withInterpreter(
    {
      hooksFile: "/x/settings.json",
      message: "Configured.",
      ready: false,
      reason: null,
      status: "installed",
      trustRequired: true,
    },
    "claude-cli",
    lookup,
  );
  expect(installed.status).toBe("installed");
  expect(installed.interpreter?.path).toBe(node);
  expect(installed.message).toStartWith("Configured. Warning:");
  expect(installed.message).toContain(join(root, "xdg", "lucid", "config.toml"));
  expect(existsSync(join(root, "xdg", "lucid", "config.toml"))).toBe(false);
  const refused = withInterpreter(
    { ...installed, interpreter: undefined, message: "Refused.", status: "refused" },
    "claude-cli",
    lookup,
  );
  expect(refused.message).toBe("Refused.");
  expect(refused.interpreter?.path).toBe(node);
});

const fakeNode = (path: string): string => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "#!/bin/sh\n");
  chmodSync(path, 0o755);
  return path;
};
const packageLocalLookup = (extra: Partial<HcnBinLookup>): HcnBinLookup => {
  const pkg = join(root, "work", "node_modules", "@dungle-scrubs", "harness-cli-normalizer");
  mkdirSync(join(pkg, "dist"), { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ bin: { hcn: "dist/cli.js" } }));
  writeFileSync(join(pkg, "dist", "cli.js"), "");
  return {
    env: "",
    nodeEnv: "",
    moduleDir: join(root, "embedded", "src", "harness"),
    cwd: join(root, "work"),
    configLocation: { home: root, xdgConfigHome: join(root, "xdg") },
    which: () => fakeNode(join(root, "bin", "node")),
    ...extra,
  };
};

test("a configured Node that cannot run is a warning, never reported as working", () => {
  mkdirSync(join(root, "xdg", "lucid"), { recursive: true });
  writeFileSync(join(root, "xdg", "lucid", "config.toml"), 'node_path = "/missing/node"\n');
  const lookup = packageLocalLookup({});
  const report = setupInterpreter(lookup);
  expect(report).toMatchObject({ path: "/missing/node", source: "config", stable: false });
  const advice = interpreterAdvice(report, "claude-cli", CONFIG);
  expect(advice).toStartWith("Warning: node_path in");
  expect(advice).toContain("not an executable file");
  expect(advice).not.toContain("Lucid will run HCN with");
  expect(
    interpreterAdvice(
      setupInterpreter(packageLocalLookup({ nodeEnv: "/missing/env-node" })),
      "claude-cli",
      CONFIG,
    ),
  ).toContain("LUCID_NODE names /missing/env-node");
});

test("an HCN that runs directly reports no interpreter in the JSON either", () => {
  expect(setupInterpreter({ env: "/x/hcn", which: () => "/usr/bin/node" })).toEqual({
    path: null,
    source: null,
    stable: false,
    hcnSource: "env",
  });
});

test("a versioned node_path is changed, not added twice", () => {
  const versioned = "/u/.local/share/mise/installs/node/24.22.2/bin/node";
  const advice = interpreterAdvice(
    packageLocal({ path: versioned, source: "config", stable: false }),
    "claude-cli",
    CONFIG,
    (path) => path === "/u/.local/share/mise/shims/node",
  );
  expect(advice).toContain(
    `Change node_path in ${CONFIG} to: node_path = "/u/.local/share/mise/shims/node"`,
  );
  expect(advice).not.toContain("Add this line");
});

test("Homebrew suggests the link for the same formula", () => {
  const keg = "/opt/homebrew/Cellar/node@22/22.12.0/bin/node";
  expect(
    interpreterAdvice(
      packageLocal({ path: keg, source: "path", stable: false }),
      "codex-cli",
      CONFIG,
      (path) => path === "/opt/homebrew/opt/node@22/bin/node",
    ),
  ).toContain('node_path = "/opt/homebrew/opt/node@22/bin/node"');
});

test("Pi without Node says continuation cannot run, not that sessions cannot register", () => {
  const advice = interpreterAdvice(
    packageLocal({ path: null, source: null, stable: false }),
    "pi-cli",
    CONFIG,
  );
  expect(advice).toContain("headless continuation cannot run");
  expect(advice).not.toContain("sessions cannot register");
});

test("the suggested line is valid TOML for any path", () => {
  const odd = '/u/my "odd" dir\\node';
  const advice = interpreterAdvice(
    packageLocal({ path: odd, source: "path" }),
    "claude-cli",
    CONFIG,
  );
  const line = advice.slice(advice.indexOf("node_path = "), advice.lastIndexOf("."));
  expect((Bun.TOML.parse(line) as { node_path: string }).node_path).toBe(odd);
});
