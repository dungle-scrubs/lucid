/**
 * `nativeOwner` reports a discriminated result (RFC 36 section 5): a
 * corroborated owner, a plain no-owner when inspection succeeded but no
 * ancestor matched, or the diagnostic of an HCN that could not run at all.
 * The fake HCN scripts stand in through `LUCID_HCN`, which nativeOwner
 * resolves at call time.
 */
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeOwner } from "../../src/harness/native-owner.js";
import { readProcessOwner } from "../../src/process-owner.js";

/** One fake hcn script: `inspect --runtime` reports `executable`; `inspect --json` reports facts. */
const fakeHcn = (dir: string, executable: string): string => {
  const path = join(dir, `hcn-${crypto.randomUUID()}.sh`);
  writeFileSync(
    path,
    `#!/bin/sh
if [ "$3" = "--runtime" ]; then
  echo '${JSON.stringify({
    argv: ["claude"],
    executable: { path: executable },
    resume: { status: "unknown" },
    v: 1,
  })}'
else
  echo '{"name":"claude"}'
fi
exit 0
`,
    { mode: 0o755 },
  );
  return path;
};

const withHcn = async (bin: string | null, work: () => Promise<void>): Promise<void> => {
  const prior = process.env.LUCID_HCN;
  if (bin === null) delete process.env.LUCID_HCN;
  else process.env.LUCID_HCN = bin;
  try {
    await work();
  } finally {
    if (prior === undefined) delete process.env.LUCID_HCN;
    else process.env.LUCID_HCN = prior;
  }
};

test("an hcn that exits before any output reports its diagnostic, not an owner", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lucid-native-owner-launch-"));
  try {
    const dead = join(dir, "dead-hcn.sh");
    writeFileSync(dead, "#!/bin/sh\nexit 127\n", { mode: 0o755 });
    await withHcn(dead, async () => {
      const result = await nativeOwner("claude");
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.diagnostic).toMatchObject({ code: "hcn-launch-failed" });
    });
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("inspection that succeeds without a matching ancestor reports no owner and no diagnostic", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lucid-native-owner-nomatch-"));
  try {
    // The fake hcn's own path exists but is no process's executable.
    const bin = fakeHcn(dir, fakeHcn(dir, "/unused/node"));
    await withHcn(bin, async () => {
      const result = await nativeOwner("claude");
      expect(result).toEqual({ ok: false });
    });
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("a corroborated ancestor is returned as the owner", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lucid-native-owner-match-"));
  try {
    const parent = readProcessOwner(process.ppid);
    if (!parent) throw new Error("Test parent identity unavailable");
    const bin = fakeHcn(dir, parent.executable);
    await withHcn(bin, async () => {
      const result = await nativeOwner("claude");
      expect(result).toEqual({ ok: true, owner: parent });
    });
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("a refusal from inspection carries its own diagnostic", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lucid-native-owner-refusal-"));
  try {
    const bin = join(dir, "refusing-hcn.sh");
    writeFileSync(bin, "#!/bin/sh\necho 'not json'\nexit 0\n", { mode: 0o755 });
    await withHcn(bin, async () => {
      const result = await nativeOwner("claude");
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.diagnostic).toMatchObject({ code: "inspection-unavailable" });
    });
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
