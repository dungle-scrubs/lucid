import { realpathSync } from "node:fs";
import { readProcessOwner } from "../process-owner.js";
import type { ProcessOwner } from "../protocol/process-owner.js";
import { type CompatibilityDiagnostic, failureDiagnostic } from "./compatibility.js";
import { createHcnRunner } from "./hcn-runner.js";
import { nodeHarnessDeps } from "./node-deps.js";
import type { HarnessName } from "./runner.js";

/** RFC 36 section 5: `ok` is false with no diagnostic when inspection
 * succeeded but no ancestor matched, and false with a diagnostic when HCN
 * itself could not run. */
export type NativeOwnerResult =
  | { readonly ok: true; readonly owner: ProcessOwner }
  | { readonly ok: false; readonly diagnostic?: CompatibilityDiagnostic };

/** Corroborate a hook's native ancestor using the executable named by hcn. */
export async function nativeOwner(harness: HarnessName): Promise<NativeOwnerResult> {
  try {
    const facts = await createHcnRunner(nodeHarnessDeps()).inspect(harness, {
      runtime: { cwd: process.cwd(), profile: "headless-turn" },
    });
    const executable = facts.runtime?.executable.path;
    if (!executable) return { ok: false };
    let pid = process.ppid;
    const visited = new Set<number>();
    while (pid > 1 && visited.size < 32 && !visited.has(pid)) {
      visited.add(pid);
      const owner = readProcessOwner(pid);
      if (!owner) return { ok: false };
      if (realpathSync(owner.executable) === realpathSync(executable)) return { ok: true, owner };
      pid = owner.parentPid;
    }
  } catch (error) {
    /* Unknown ownership never becomes permission to take over. */
    return { ok: false, diagnostic: failureDiagnostic(error) };
  }
  return { ok: false };
}
