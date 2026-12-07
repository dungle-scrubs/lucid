import { expect, test } from "bun:test";
import { installationProblem, selectionProblem } from "../../src/harness/compatibility.js";
import { parseCompatibilityDiagnostic } from "../../src/protocol/compatibility.js";

test("operation diagnostics retain safe resolution details without package advice", () => {
  const diagnostic = installationProblem({
    lookupRoot: null,
    path: "/selected/hcn",
    source: "env",
  });
  expect(parseCompatibilityDiagnostic(diagnostic)).toEqual(diagnostic);
  expect(diagnostic.hcn).toEqual({ lookupRoot: null, path: "/selected/hcn", source: "env" });
  expect(JSON.stringify(diagnostic)).not.toMatch(/version|pins|minimum|upgrade|update/i);
});

test("an HCN refusal retains its issue while bounding and cleaning text", () => {
  const diagnostic = selectionProblem(
    { harness: "claude", model: "selected" },
    undefined,
    "selection-unsupported",
    "\u001b[31mHCN refused this selection (unsupported-option)",
  );
  expect(diagnostic.message).toContain("unsupported-option");
  expect(diagnostic.message).not.toContain("\u001b");
  expect(diagnostic.remedy).not.toMatch(/update|upgrade|downgrade|version/);
  expect(parseCompatibilityDiagnostic({ ...diagnostic, v: undefined })).toBeUndefined();
});

test("interpreter diagnostics parse, and diagnostics stored before them stay valid", () => {
  const old = installationProblem({ lookupRoot: null, path: "/selected/hcn", source: "env" });
  expect(parseCompatibilityDiagnostic(JSON.parse(JSON.stringify(old)))).toEqual(old);
  for (const code of ["hcn-interpreter-missing", "hcn-interpreter-invalid"] as const) {
    const diagnostic = {
      ...old,
      code,
      hcn: {
        lookupRoot: "/checkout",
        path: "/checkout/node_modules/hcn/dist/cli.js",
        source: "node_modules(cwd)",
        interpreter: { path: code === "hcn-interpreter-missing" ? null : "/x/node", source: null },
      },
    };
    expect(parseCompatibilityDiagnostic(diagnostic)).toEqual(diagnostic);
  }
  const withSource = {
    ...old,
    hcn: { ...old.hcn, interpreter: { path: "/usr/bin/node", source: "path" as const } },
  };
  expect(parseCompatibilityDiagnostic(withSource)).toEqual(withSource);
  expect(
    parseCompatibilityDiagnostic({
      ...old,
      hcn: { ...old.hcn, interpreter: { path: "/n", source: "shebang" } },
    }),
  ).toBeUndefined();
  expect(
    parseCompatibilityDiagnostic({ ...old, hcn: { ...old.hcn, interpreter: "node" } }),
  ).toBeUndefined();
  expect(parseCompatibilityDiagnostic({ ...old, code: "hcn-launch-failed" })).toBeDefined();
  expect(parseCompatibilityDiagnostic({ ...old, code: "not-a-code" })).toBeUndefined();
});
