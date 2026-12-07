/**
 * Which hcn actually runs.
 *
 * The order is LUCID_HCN, then the package-local entry, then PATH. The
 * package-local lookup happens more than once, and the later looks exist because
 * `import.meta.url` inside a `bun build --compile` executable points into
 * the embedded filesystem: a path resolved from it names something that
 * cannot exist, so a built binary fell straight through to PATH and used
 * whatever hcn was installed globally.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type HcnBinLookup,
  nodeHarnessDeps,
  prepareNodeHarness,
  resolveHcnBin,
  resolveInterpreter,
} from "../../src/harness/node-deps.js";
import { HarnessSpawnError } from "../../src/harness/runner.js";

let root: string;

// Every lookup is injected, so nothing here touches the process's own cwd
// or environment. A test that changed either would reach into every other
// test file in the run.
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lucid-hcnbin-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Install HCN under `dir/node_modules` the way a package manager does:
 * a manifest naming its entry, and a `.bin/hcn` shim beside it. The shim is
 * a shell script, as pnpm writes it, so a lookup that used it would run the
 * wrong file. */
const installHcn = (dir: string): string => {
  const pkg = join(dir, "node_modules", "@dungle-scrubs", "harness-cli-normalizer");
  mkdirSync(join(pkg, "dist"), { recursive: true });
  writeFileSync(
    join(pkg, "package.json"),
    JSON.stringify({ name: "@dungle-scrubs/harness-cli-normalizer", bin: { hcn: "dist/cli.js" } }),
  );
  writeFileSync(join(pkg, "dist", "cli.js"), "#!/usr/bin/env node\n");
  mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true });
  writeFileSync(join(dir, "node_modules", ".bin", "hcn"), '#!/bin/sh\nexec node "$0"\n');
  return join(pkg, "dist", "cli.js");
};

/** An executable file standing in for Node. */
const fakeNode = (dir: string, name = "node"): string => {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, "#!/bin/sh\n");
  chmodSync(path, 0o755);
  return path;
};

describe("resolving the hcn binary", () => {
  /** A module directory with no package-local install under it, which is
   * what a built binary always has, since its modules live inside the
   * executable. */
  const noBesideBin = (): string => join(root, "embedded", "src", "harness");

  test("LUCID_HCN wins over everything", () => {
    expect(resolveHcnBin({ env: "/somewhere/else/hcn" })).toEqual({
      bin: "/somewhere/else/hcn",
      source: "env",
    });
  });

  test("an empty LUCID_HCN is not a choice", () => {
    expect(resolveHcnBin({ env: "", moduleDir: noBesideBin(), cwd: root }).source).not.toBe("env");
  });

  test("a package-local install beside the module is used through its manifest", () => {
    const entry = installHcn(root);
    const got = resolveHcnBin({ env: "", moduleDir: join(root, "src", "harness"), cwd: "/" });
    expect(got).toEqual({
      bin: entry,
      source: "package-dependency",
      lookupRoot: expect.any(String),
    });
  });

  test("with none beside the module, a node_modules beside the cwd is used", () => {
    // The case a built binary is in, and the one that was broken: the
    // lookup beside the module can never hit, so without this it fell
    // through to PATH and used whatever hcn was installed globally.
    // A sibling of the module folder, so module resolution cannot reach it.
    const work = join(root, "work");
    const entry = installHcn(work);
    const got = resolveHcnBin({ env: "", moduleDir: noBesideBin(), cwd: work });
    expect(got).toEqual({ bin: entry, source: "node_modules(cwd)", lookupRoot: work });
  });

  test("a .bin/hcn shim alone is never run", () => {
    mkdirSync(join(root, "node_modules", ".bin"), { recursive: true });
    writeFileSync(join(root, "node_modules", ".bin", "hcn"), "#!/bin/sh\n");
    expect(resolveHcnBin({ env: "", moduleDir: noBesideBin(), cwd: root })).toEqual({
      bin: "hcn",
      source: "path",
    });
  });

  test("an npm install resolves its hoisted dependency outside the working folder", () => {
    const dependency = join(root, "node_modules", "@dungle-scrubs", "harness-cli-normalizer");
    mkdirSync(join(dependency, "dist"), { recursive: true });
    writeFileSync(
      join(dependency, "package.json"),
      JSON.stringify({ name: "@dungle-scrubs/harness-cli-normalizer" }),
    );
    writeFileSync(join(dependency, "dist", "cli.js"), "#!/usr/bin/env node\n");
    const moduleDir = join(root, "node_modules", "@dungle-scrubs", "lucid", "dist", "package");
    expect(resolveHcnBin({ env: "", moduleDir, cwd: "/" })).toEqual({
      bin: join(dependency, "dist", "cli.js"),
      source: "package-dependency",
      lookupRoot: dependency,
    });
  });

  test("a compiled binary finds its checkout dependency from another working folder", () => {
    const entry = installHcn(root);
    expect(
      resolveHcnBin({
        env: "",
        moduleDir: "/$bunfs/root",
        executablePath: join(root, "dist", "lucid"),
        cwd: "/",
      }),
    ).toEqual({ bin: entry, source: "node_modules(executable)", lookupRoot: root });
  });

  test("with nothing local, it falls to PATH", () => {
    expect(resolveHcnBin({ env: "", moduleDir: noBesideBin(), cwd: join(root, "empty") })).toEqual({
      bin: "hcn",
      source: "path",
    });
  });
});

describe("choosing the Node that runs a package-local HCN", () => {
  const config = (text: string) => {
    mkdirSync(join(root, "xdg", "lucid"), { recursive: true });
    writeFileSync(join(root, "xdg", "lucid", "config.toml"), text);
  };
  const location = () => ({ home: join(root, "home"), xdgConfigHome: join(root, "xdg") });
  const noNode = () => null;

  test("LUCID_NODE wins over node_path and PATH", () => {
    const env = fakeNode(join(root, "env"));
    config(`node_path = "${fakeNode(join(root, "config"))}"\n`);
    expect(
      resolveInterpreter({
        nodeEnv: env,
        configLocation: location(),
        which: () => "/usr/bin/node",
      }),
    ).toEqual({ ok: true, path: env, source: "env" });
  });

  test("node_path wins over PATH, and ~/ means the home folder", () => {
    const node = fakeNode(join(root, "home", "bin"));
    config('node_path = "~/bin/node"\n');
    expect(
      resolveInterpreter({ nodeEnv: "", configLocation: location(), which: () => "/usr/bin/node" }),
    ).toEqual({ ok: true, path: node, source: "config" });
  });

  test("with neither set, PATH supplies node", () => {
    expect(
      resolveInterpreter({ nodeEnv: "", configLocation: location(), which: () => "/usr/bin/node" }),
    ).toEqual({ ok: true, path: "/usr/bin/node", source: "path" });
  });

  test("a symlink to an executable is accepted", () => {
    const target = fakeNode(join(root, "real"));
    const link = join(root, "linked-node");
    symlinkSync(target, link);
    expect(
      resolveInterpreter({ nodeEnv: link, configLocation: location(), which: noNode }),
    ).toEqual({ ok: true, path: link, source: "env" });
  });

  test("a wrong LUCID_NODE fails without falling through to node_path or PATH", () => {
    config(`node_path = "${fakeNode(join(root, "config"))}"\n`);
    for (const nodeEnv of ["node", "   ", join(root, "missing"), root]) {
      const got = resolveInterpreter({
        nodeEnv,
        configLocation: location(),
        which: () => "/usr/bin/node",
      });
      expect(got).toMatchObject({ ok: false, code: "hcn-interpreter-invalid", source: "env" });
    }
  });

  test("a file that cannot execute is not an interpreter", () => {
    const path = join(root, "plain");
    writeFileSync(path, "");
    chmodSync(path, 0o644);
    expect(
      resolveInterpreter({ nodeEnv: path, configLocation: location(), which: noNode }),
    ).toMatchObject({ ok: false, code: "hcn-interpreter-invalid" });
  });

  test("a wrong node_path fails without falling through, and names the file", () => {
    for (const value of ['"relative/node"', `"${join(root, "missing")}"`, "3"]) {
      config(`node_path = ${value}\n`);
      const got = resolveInterpreter({
        nodeEnv: "",
        configLocation: location(),
        which: () => "/usr/bin/node",
      });
      expect(got).toMatchObject({ ok: false, code: "hcn-interpreter-invalid", source: "config" });
      if (!got.ok) expect(got.message).toContain(join(root, "xdg", "lucid", "config.toml"));
    }
  });

  test("a mistake elsewhere in the file does not stop node_path", () => {
    const node = fakeNode(join(root, "bin"));
    config(`version = 7\nhold_minutes = "x"\nnode_path = "${node}"\n[defaults]\nbogus = 1\n`);
    expect(resolveInterpreter({ nodeEnv: "", configLocation: location(), which: noNode })).toEqual({
      ok: true,
      path: node,
      source: "config",
    });
  });

  test("an empty or directory bin in the manifest is not an entry", () => {
    const work = join(root, "work");
    const entry = installHcn(work);
    const manifest = join(
      work,
      "node_modules",
      "@dungle-scrubs",
      "harness-cli-normalizer",
      "package.json",
    );
    for (const bin of ["", { hcn: "" }, { hcn: "." }]) {
      writeFileSync(manifest, JSON.stringify({ bin }));
      const got = resolveHcnBin({ env: "", moduleDir: join(root, "embedded", "x"), cwd: work });
      // "" falls back to the conventional entry; "." names a directory and is refused.
      expect(got.bin).toBe(typeof bin === "object" && bin.hcn === "." ? "hcn" : entry);
    }
  });

  test("no Node anywhere is reported as missing, with the file to edit", () => {
    const got = resolveInterpreter({ nodeEnv: "", configLocation: location(), which: noNode });
    expect(got).toMatchObject({ ok: false, code: "hcn-interpreter-missing", path: null });
    if (!got.ok) {
      expect(got.remedy).toContain(join(root, "xdg", "lucid", "config.toml"));
      expect(got.remedy).toContain("node_path");
      expect(got.remedy).toContain("LUCID_NODE");
    }
  });
});

describe("launching a package-local HCN", () => {
  const lookup = (extra: Partial<HcnBinLookup>): HcnBinLookup => ({
    env: "",
    moduleDir: join(root, "embedded", "src", "harness"),
    cwd: root,
    configLocation: { home: join(root, "home"), xdgConfigHome: join(root, "xdg") },
    ...extra,
  });

  test("HCN runs through the chosen interpreter, not its shebang", async () => {
    installHcn(root);
    // A real interpreter that ignores the entry and reports how it was called.
    const node = join(root, "bin", "node");
    mkdirSync(join(root, "bin"), { recursive: true });
    writeFileSync(node, '#!/bin/sh\nprintf "%s|" "$0" "$@"\n');
    chmodSync(node, 0o755);
    const startup = await prepareNodeHarness(lookup({ nodeEnv: node }));
    expect(startup.diagnostics).toEqual([]);
    const deps = startup.deps;
    if (!deps) throw new Error("expected deps");
    expect(deps.installation?.interpreter).toEqual({ path: node, source: "env" });
    const child = deps.spawn([deps.bin, "inspect", "claude"], {});
    let output = "";
    child.endInput();
    for await (const part of child.stdout) output += part;
    expect(await child.exited).toBe(0);
    expect(output).toBe(`${node}|${deps.bin}|inspect|claude|`);
  });

  test("a missing interpreter keeps startup alive and fails the first launch with its diagnostic", async () => {
    installHcn(root);
    const startup = await prepareNodeHarness(lookup({ nodeEnv: "", which: () => null }));
    expect(startup.diagnostics).toMatchObject([
      { code: "hcn-interpreter-missing", hcn: { interpreter: { path: null, source: null } } },
    ]);
    const deps = startup.deps;
    if (!deps) throw new Error("expected deps");
    let thrown: unknown;
    try {
      deps.spawn([deps.bin, "inspect", "claude"], {});
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(HarnessSpawnError);
    expect((thrown as HarnessSpawnError).diagnostic?.code).toBe("hcn-interpreter-missing");
    expect(() => deps.spawnInteractive?.([deps.bin, "interactive"], { cwd: root })).toThrow(
      HarnessSpawnError,
    );
  });

  test("argv that is not HCN itself is launched unchanged", async () => {
    installHcn(root);
    const deps = nodeHarnessDeps(undefined, lookup({ nodeEnv: "", which: () => null }));
    const child = deps.spawn([process.execPath, "-e", "process.stdout.write('direct')"], {});
    let output = "";
    try {
      child.endInput();
      for await (const part of child.stdout) output += part;
      expect(await child.exited).toBe(0);
      expect(output).toBe("direct");
    } finally {
      child.disposeOutput();
      child.kill();
    }
  });

  test("LUCID_HCN and a PATH hcn run directly, with no interpreter", async () => {
    const startup = await prepareNodeHarness(lookup({ env: "/x/hcn", which: () => null }));
    expect(startup.diagnostics).toEqual([]);
    expect(startup.deps?.installation?.interpreter).toBeUndefined();
  });
});
