import { describe, expect, test } from "bun:test";
import { harnessForName, harnessNames } from "../../src/cli/harness.js";

// The resolver is the one seam that owns `name -> harness`. These tests pin
// its surface: the four harnesses with their documented aliases, the claude
// default, and the refusal that names what lucid supports.

describe("harness name resolution", () => {
  test("the four harnesses and their aliases resolve", () => {
    const names: Record<string, "claude" | "codex" | "pi" | "muse"> = {
      claude: "claude",
      "claude-code": "claude",
      codex: "codex",
      "codex-cli": "codex",
      pi: "pi",
      "pi-coding-agent": "pi",
      muse: "muse",
    };
    for (const [name, harness] of Object.entries(names)) expect(harnessForName(name)).toBe(harness);
  });

  test("a missing or blank name falls back to claude", () => {
    const prior = process.env.LUCID_HARNESS;
    delete process.env.LUCID_HARNESS;
    try {
      expect(harnessForName()).toBe("claude");
      expect(harnessForName("   ")).toBe("claude");
    } finally {
      if (prior !== undefined) process.env.LUCID_HARNESS = prior;
    }
  });

  test("opencode and opencode-ai are refused like any unknown harness, with the supported list", () => {
    // hcn 0.9.20 made opencode its own harness, so an alias that silently
    // ran muse now names the wrong thing. Refusing these names the way any
    // unknown harness is refused shows the caller what lucid supports.
    for (const name of ["opencode", "opencode-ai"])
      expect(() => harnessForName(name)).toThrow(
        `unknown harness "${name}" (known: claude, claude-code, codex, codex-cli, pi, pi-coding-agent, muse)`,
      );
    expect(harnessNames()).not.toContain("opencode");
    expect(harnessNames()).not.toContain("opencode-ai");
  });

  test("a name that is no harness at all is refused with the supported list", () => {
    expect(() => harnessForName("sonnet")).toThrow('unknown harness "sonnet"');
  });
});
