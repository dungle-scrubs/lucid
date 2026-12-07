import { existsSync } from "node:fs";
import { userConfigPath } from "../config/user-config.js";
import { type HcnBinLookup, resolveHcnBin, resolveInterpreter } from "../harness/node-deps.js";
import type { InterpreterSource } from "../protocol/compatibility.js";
import type { HookSetupResult } from "./hook-setup.js";

/** How hooks started by this setup will run HCN (RFC 36 section 7). */
export interface SetupInterpreter {
  /** As configured or found, not dereferenced. */
  readonly path: string | null;
  readonly source: InterpreterSource | null;
  /** False inside a versioned install folder, which an upgrade replaces. */
  readonly stable: boolean;
  /** Where HCN itself comes from; only a package-local HCN uses this Node. */
  readonly hcnSource: string;
  /** Why a configured Node cannot be used (`hcn-interpreter-invalid`). */
  readonly problem?: string;
}

/** A path under a versioned install (`.../node/24.22.2/...`, `.../v24.1.0/...`,
 * Homebrew `Cellar/`) stops existing when that version is replaced. */
export function stableNodePath(path: string): boolean {
  return !/\/Cellar\//.test(path) && !/\/v?\d+\.\d+\.\d+\//.test(path);
}

/** A stable path to suggest instead of a versioned one, when one exists: a
 * mise `lts` link or shim, or Homebrew's link for the same formula. */
function stableAlternative(path: string, exists: (path: string) => boolean): string | null {
  const mise = /^(.*\/mise)\/installs\/node\/\d+\.\d+\.\d+\//.exec(path)?.[1];
  const brew = /^(.*?)\/Cellar\/(node(?:@\d+)?)\/[^/]+\/bin\/node$/.exec(path);
  const candidates = [
    ...(mise === undefined ? [] : [`${mise}/installs/node/lts/bin/node`, `${mise}/shims/node`]),
    ...(brew === null ? [] : [`${brew[1]}/opt/${brew[2]}/bin/node`]),
  ];
  return candidates.find((candidate) => candidate !== path && exists(candidate)) ?? null;
}

const PACKAGE_LOCAL_SOURCES = new Set([
  "package-dependency",
  "node_modules",
  "node_modules(executable)",
  "node_modules(cwd)",
]);

export function setupInterpreter(lookup: HcnBinLookup = {}): SetupInterpreter {
  const hcn = resolveHcnBin(lookup);
  // LUCID_HCN and a PATH hcn run directly; no Node is chosen for them.
  if (!PACKAGE_LOCAL_SOURCES.has(hcn.source))
    return { path: null, source: null, stable: false, hcnSource: hcn.source };
  const interpreter = resolveInterpreter(lookup);
  return {
    path: interpreter.path,
    source: interpreter.source,
    stable: interpreter.ok && stableNodePath(interpreter.path),
    hcnSource: hcn.source,
    ...(interpreter.ok || interpreter.code !== "hcn-interpreter-invalid"
      ? {}
      : { problem: `${interpreter.message} ${interpreter.remedy}` }),
  };
}

const SOURCE_LABEL: Record<InterpreterSource, string> = {
  config: "node_path",
  env: "LUCID_NODE",
  path: "this shell's PATH",
};

/** The human advice setup adds: which Node hooks will use, and the exact
 * `node_path` line to add when that choice will not survive another launcher
 * or an upgrade. Setup never writes the configuration file itself. */
export function interpreterAdvice(
  setup: SetupInterpreter,
  iface: "claude-cli" | "codex-cli" | "pi-cli",
  configPath: string,
  exists: (path: string) => boolean = existsSync,
): string {
  const piNote =
    iface === "pi-cli"
      ? " For Pi, this Node runs headless continuation, not session registration."
      : "";
  if (setup.hcnSource === "env" || setup.hcnSource === "path")
    return `HCN comes from ${setup.hcnSource === "env" ? "LUCID_HCN" : "PATH"} and runs directly, so node_path does not apply.`;
  // A TOML basic string: JSON's escaping is valid TOML for any path.
  const line = (path: string): string => `node_path = ${JSON.stringify(path)}`;
  // Adding a second node_path key would make the file invalid TOML.
  const write =
    setup.source === "config"
      ? `Change node_path in ${configPath} to:`
      : `Add this line to ${configPath}:`;
  const cannot =
    iface === "pi-cli" ? "headless continuation cannot run" : "sessions cannot register";
  if (setup.problem !== undefined) return `Warning: ${setup.problem}${piNote}`;
  if (setup.path === null)
    return `Warning: Lucid found no Node to run HCN, so ${cannot}. ${write} ${line("/absolute/path/to/node")}.${piNote}`;
  const from = setup.source === null ? "" : ` (from ${SOURCE_LABEL[setup.source]})`;
  if (!setup.stable) {
    const better = stableAlternative(setup.path, exists);
    return `Warning: Lucid will run HCN with ${setup.path}${from}, a versioned install that an upgrade removes. ${write} ${line(better ?? "/stable/path/to/node")}${better === null ? ", using a path that survives upgrades, such as a version manager's shim or lts link" : ""}.${piNote}`;
  }
  if (setup.source === "path")
    return `Warning: Lucid found Node on this shell's PATH (${setup.path}), but apps that start sessions often have a shorter PATH. ${write} ${line(setup.path)}.${piNote}`;
  return `Lucid will run HCN with ${setup.path}${from}.${piNote}`;
}

/** Attach the interpreter report to a setup result. A refused setup keeps
 * its own message: the Node question only matters once hooks are in place. */
export function withInterpreter(
  result: HookSetupResult,
  iface: "claude-cli" | "codex-cli" | "pi-cli",
  lookup: HcnBinLookup = {},
): HookSetupResult {
  const interpreter = setupInterpreter(lookup);
  if (result.status === "refused") return { ...result, interpreter };
  const advice = interpreterAdvice(interpreter, iface, userConfigPath(lookup.configLocation));
  return { ...result, interpreter, message: `${result.message} ${advice}` };
}
