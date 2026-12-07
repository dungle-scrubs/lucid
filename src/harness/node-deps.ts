import { spawn as nodeSpawn } from "node:child_process";
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, resolve } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { HEADLESS_NATIVE_ROLE, NATIVE_ROLE_ENV, selfInvocation } from "../cli/invocation.js";
import { type ConfigLocation, readNodePath } from "../config/user-config.js";
import type { InterpreterSource } from "../protocol/compatibility.js";
import {
  type CompatibilityDiagnostic,
  errnoCode,
  type HcnInstallation,
  safeFact,
  safeInstallation,
} from "./compatibility.js";
import type { HarnessDeps, HcnProcess, SpawnHcn, SpawnInteractiveHcn } from "./process.js";
import { HarnessSpawnError } from "./runner.js";

/** Where to look, injected so every branch is reachable in a test.
 * Production passes nothing. */
export interface HcnBinLookup extends InterpreterLookup {
  readonly env?: string;
  /** Stands in for this module's own directory. */
  readonly moduleDir?: string;
  readonly cwd?: string;
  readonly executablePath?: string;
}

/** How the Node interpreter for a package-local HCN is chosen. */
export interface InterpreterLookup {
  /** Stands in for LUCID_NODE. */
  readonly nodeEnv?: string;
  readonly configLocation?: ConfigLocation;
  /** Stands in for a PATH search. */
  readonly which?: (command: string) => string | null;
}

const PACKAGE = "@dungle-scrubs/harness-cli-normalizer";

/** The HCN entry a manifest names. Never `node_modules/.bin/hcn`, which a
 * package manager may write as a shell shim rather than a link. */
function manifestEntry(manifest: string): string | null {
  let bin: unknown;
  try {
    bin = (JSON.parse(readFileSync(manifest, "utf8")) as { bin?: unknown }).bin;
  } catch {
    return null;
  }
  const named =
    typeof bin === "string"
      ? bin
      : typeof bin === "object" && bin !== null
        ? (bin as Record<string, unknown>).hcn
        : undefined;
  const entry = resolve(
    dirname(manifest),
    typeof named === "string" && named.trim() !== "" ? named : "dist/cli.js",
  );
  try {
    return statSync(entry).isFile() ? entry : null;
  } catch {
    return null;
  }
}

/** The entry of an HCN installed under `root/node_modules`, if there is one. */
function entryUnder(root: string): string | null {
  return manifestEntry(resolve(root, "node_modules", PACKAGE, "package.json"));
}

export interface ResolvedHcn {
  readonly bin: string;
  readonly source: string;
  /** Where the package-local lookup found HCN; absent for LUCID_HCN and PATH. */
  readonly lookupRoot?: string;
}

/** LUCID_HCN, then the package-local entry, then PATH.
 *
 * The package-local entry is looked for more than once, and the later looks
 * matter for a built binary. `import.meta.url` inside a `bun build
 * --compile` executable points into the embedded filesystem, so a path
 * resolved from it names something that cannot exist and the lookup falls
 * straight through to PATH. `bun run build` is the documented install, so
 * the documented path was the one that silently picked up whatever `hcn`
 * happened to be on PATH, a stale global, in the case that found this.
 *
 * Looking beside the executable and the current directory as well fixes it
 * for the case that matters: a built binary run from inside a checkout. */
export const resolveHcnBin = (opts: HcnBinLookup = {}): ResolvedHcn => {
  const env = opts.env ?? process.env.LUCID_HCN;
  if (env !== undefined && env !== "") return { bin: env, source: "env" };
  const here = opts.moduleDir ?? dirname(fileURLToPath(import.meta.url));
  // Resolve the installed dependency from this package, including npm hoisting.
  try {
    const manifest = createRequire(resolve(here, "lookup.cjs")).resolve(`${PACKAGE}/package.json`);
    const bin = manifestEntry(manifest);
    if (bin) return { bin, source: "package-dependency", lookupRoot: dirname(manifest) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "MODULE_NOT_FOUND") throw error;
  }
  const checkout = resolve(here, "..", "..");
  const beside = entryUnder(checkout);
  if (beside) return { bin: beside, source: "node_modules", lookupRoot: checkout };
  const executable =
    opts.executablePath ??
    (import.meta.url.startsWith("file:///$bunfs/") ? process.execPath : undefined);
  if (executable) {
    const root = resolve(dirname(executable), "..");
    const bin = entryUnder(root);
    if (bin) return { bin, source: "node_modules(executable)", lookupRoot: root };
  }
  const cwd = resolve(opts.cwd ?? process.cwd());
  const fromCwd = entryUnder(cwd);
  if (fromCwd) return { bin: fromCwd, source: "node_modules(cwd)", lookupRoot: cwd };
  return { bin: "hcn", source: "path" };
};

export type InterpreterResolution =
  | { readonly ok: true; readonly path: string; readonly source: InterpreterSource }
  | {
      readonly ok: false;
      readonly code: "hcn-interpreter-missing" | "hcn-interpreter-invalid";
      readonly path: string | null;
      readonly source: InterpreterSource | null;
      readonly message: string;
      readonly remedy: string;
    };

const executableFile = (path: string): boolean => {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** LUCID_NODE, then `node_path` in the configuration file, then PATH.
 *
 * A setting someone made and got wrong fails here rather than falling
 * through: silently running a different Node would hide the mistake. No
 * Node version is checked; HCN owns its own engine floor. */
export function resolveInterpreter(lookup: InterpreterLookup = {}): InterpreterResolution {
  const config = readNodePath(lookup.configLocation);
  const where = `Set node_path = "/absolute/path/to/node" in ${config.path}, or set LUCID_NODE to that path, then try again.`;
  const env = lookup.nodeEnv ?? process.env.LUCID_NODE;
  if (env !== undefined && env !== "") {
    if (isAbsolute(env) && executableFile(env)) return { ok: true, path: env, source: "env" };
    return {
      ok: false,
      code: "hcn-interpreter-invalid",
      path: env,
      source: "env",
      message: isAbsolute(env)
        ? `LUCID_NODE names ${safeFact(env)}, which is not an executable file.`
        : `LUCID_NODE must be an absolute path; it is set to "${safeFact(env) ?? ""}".`,
      remedy: `Point LUCID_NODE at an executable Node, or unset it to use node_path in ${config.path}, then try again.`,
    };
  }
  if (config.value !== null) {
    const value = config.value;
    if (typeof value === "string" && isAbsolute(value) && executableFile(value))
      return { ok: true, path: value, source: "config" };
    return {
      ok: false,
      code: "hcn-interpreter-invalid",
      path: typeof value === "string" ? value : null,
      source: "config",
      message:
        typeof value === "string" && isAbsolute(value)
          ? `node_path in ${config.path} names ${safeFact(value)}, which is not an executable file.`
          : `node_path in ${config.path} must be an absolute path or begin with ~/; it is set to ${typeof value === "string" ? `"${safeFact(value) ?? ""}"` : "a non-text value"}.`,
      remedy: `Correct node_path in ${config.path} so it names an executable Node, or remove it and set LUCID_NODE instead, then try again.`,
    };
  }
  const found = (lookup.which ?? ((command) => Bun.which(command)))("node");
  if (found) return { ok: true, path: found, source: "path" };
  return {
    ok: false,
    code: "hcn-interpreter-missing",
    path: null,
    source: null,
    message: "Lucid could not find Node to run HCN: no node executable is on this process's PATH.",
    remedy: where,
  };
}

function interpreterProblem(
  failure: Extract<InterpreterResolution, { ok: false }>,
  installation: HcnInstallation,
): CompatibilityDiagnostic {
  return {
    v: 1,
    code: failure.code,
    harness: null,
    hcn: safeInstallation(installation),
    message: failure.message,
    observedAt: new Date().toISOString(),
    operation: "starting HCN",
    origin: "runtime-start",
    remedy: failure.remedy,
    scope: "runtime",
    severity: "error",
  };
}

const decodedOutput = (stream: NodeJS.ReadableStream | null): AsyncIterable<string> => ({
  async *[Symbol.asyncIterator]() {
    if (stream === null) return;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    try {
      for await (const chunk of stream) {
        const text = typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
        if (text) yield text;
      }
    } catch (cause) {
      // A child that failed to spawn has its pipes destroyed without an end.
      // That is the end of its output; the spawn error says why.
      if ((cause as NodeJS.ErrnoException).code !== "ERR_STREAM_PREMATURE_CLOSE") throw cause;
    }
    const tail = decoder.decode();
    if (tail) yield tail;
  },
});

/** Kept separate so compiled routing can be checked without launching a child. */
export const hcnSupervisorInvocation = (argv: readonly string[]): readonly string[] => {
  return selfInvocation(["_hcn-supervise", ...argv]);
};

const spawnHcn = (
  argv: readonly string[],
  opts: { readonly cwd?: string; readonly env?: Readonly<Record<string, string>> },
  supervised: boolean,
): HcnProcess => {
  const supervisor = hcnSupervisorInvocation(argv);
  const [bin, ...args] = supervised ? supervisor : argv;
  if (bin === undefined) throw new HarnessSpawnError("empty argv");
  let child: ReturnType<typeof nodeSpawn>;
  try {
    child = nodeSpawn(bin, args, {
      stdio: supervised ? ["pipe", "pipe", "pipe", "ipc"] : ["pipe", "pipe", "pipe"],
      ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
      env: { ...process.env, ...opts.env, [NATIVE_ROLE_ENV]: HEADLESS_NATIVE_ROLE },
    });
  } catch (cause) {
    throw new HarnessSpawnError(cause);
  }
  const launch = Promise.withResolvers<string | null>();
  // Registered before "ready" so a supervisor's report cannot be missed.
  if (supervised)
    child.on("message", (message: unknown) => {
      if (typeof message === "object" && message !== null && "spawnError" in message)
        launch.resolve(errnoCode(message.spawnError));
    });
  child.once("error", (cause) => launch.resolve(errnoCode((cause as NodeJS.ErrnoException).code)));
  child.once("close", () => launch.resolve(null));
  if (supervised) {
    child.send("ready", () => {});
  }
  const inputError = new Promise<void>((resolve) => {
    child.stdin?.once("error", () => resolve());
  });
  return {
    inputError,
    spawnError: launch.promise,
    stdout: decodedOutput(child.stdout),
    stderr: decodedOutput(child.stderr),
    exited: new Promise<number | null>((res) => {
      child.on("close", (code) => res(code));
      child.on("error", () => res(null));
    }),
    write(line: string): void {
      child.stdin?.write(line);
    },
    endInput(): void {
      child.stdin?.end();
    },
    disposeOutput(): void {
      child.stdout?.destroy();
      child.stderr?.destroy();
    },
    kill(signal: "SIGTERM" | "SIGKILL" = "SIGTERM"): void {
      child.kill(signal);
    },
  };
};

export const nodeSpawnHcn: SpawnHcn = (argv, opts) => spawnHcn(argv, opts, false);

/** Keep the caller's terminal and process group. HCN supervises its own native child. */
export const nodeSpawnInteractiveHcn: SpawnInteractiveHcn = (argv, opts) => {
  const [binary, ...args] = argv;
  if (!binary) throw new HarnessSpawnError("empty argv");
  let child: ReturnType<typeof nodeSpawn>;
  try {
    child = nodeSpawn(binary, args, {
      cwd: opts.cwd,
      stdio: ["inherit", "inherit", "inherit", "pipe"],
    });
  } catch (cause) {
    throw new HarnessSpawnError(cause);
  }
  const control = child.stdio[3] instanceof Readable ? child.stdio[3] : null;
  return {
    control: decodedOutput(control),
    exited: new Promise<number | null>((resolve) => {
      child.once("close", (code) => resolve(code));
      child.on("error", () => {
        if (child.pid === undefined) resolve(null);
      });
    }),
    disposeControl: () => {
      control?.destroy();
    },
    kill: (signal = "SIGTERM") => {
      child.kill(signal);
    },
  };
};

const PACKAGE_LOCAL = new Set([
  "package-dependency",
  "node_modules",
  "node_modules(executable)",
  "node_modules(cwd)",
]);

interface SelectedHarness {
  readonly deps: HarnessDeps;
  readonly diagnostic: CompatibilityDiagnostic | null;
}

/** Resolve HCN and, for a package-local one, its interpreter. Never throws
 * for an interpreter problem: the first launch raises it, so record reads
 * and settings stay available. */
function selectHarness(
  lookup: HcnBinLookup,
  log?: (event: Record<string, unknown>) => void,
): SelectedHarness {
  const selected = resolveHcnBin(lookup);
  const path = isAbsolute(selected.bin)
    ? selected.bin
    : Bun.which(selected.bin, { cwd: lookup.cwd ?? process.cwd() });
  const bin = path ?? selected.bin;
  const base: HcnInstallation = {
    lookupRoot: selected.lookupRoot ?? null,
    path,
    source: selected.source,
  };
  if (!PACKAGE_LOCAL.has(selected.source)) {
    log?.({ event: "hcn_resolved", bin, source: selected.source });
    return { deps: harnessDeps(bin, base, (argv) => argv, log), diagnostic: null };
  }
  const interpreter = resolveInterpreter(lookup);
  const installation: HcnInstallation = {
    ...base,
    interpreter: { path: interpreter.path, source: interpreter.source },
  };
  log?.({
    event: "hcn_resolved",
    bin,
    source: selected.source,
    interpreter: interpreter.path,
    interpreterSource: interpreter.source,
  });
  const diagnostic = interpreter.ok ? null : interpreterProblem(interpreter, installation);
  // Only a launch of HCN itself goes through the interpreter; callers may
  // spawn other argv through the same deps.
  const launch = (argv: readonly string[]): readonly string[] => {
    if (argv[0] !== bin) return argv;
    if (interpreter.ok) return [interpreter.path, ...argv];
    throw new HarnessSpawnError(interpreter.message, diagnostic ?? undefined);
  };
  return { deps: harnessDeps(bin, installation, launch, log), diagnostic };
}

export interface HarnessStartup {
  readonly deps: HarnessDeps | null;
  readonly diagnostics: readonly CompatibilityDiagnostic[];
}

/** Resolve the executable without launching it. Operations report their own failures. */
export async function prepareNodeHarness(lookup: HcnBinLookup = {}): Promise<HarnessStartup> {
  const { deps, diagnostic } = selectHarness(lookup);
  return { deps, diagnostics: diagnostic ? [diagnostic] : [] };
}

export const nodeHarnessDeps = (
  log?: (event: Record<string, unknown>) => void,
  lookup: HcnBinLookup = {},
): HarnessDeps => selectHarness(lookup, log).deps;

function harnessDeps(
  bin: string,
  installation: HcnInstallation,
  launch: (argv: readonly string[]) => readonly string[],
  log?: (event: Record<string, unknown>) => void,
): HarnessDeps {
  return {
    installation,
    spawn: (argv, opts) => spawnHcn(launch(argv), opts, true),
    spawnInteractive: (argv, opts) => nodeSpawnInteractiveHcn(launch(argv), opts),
    bin,
    ...(log === undefined ? {} : { log }),
  };
}
