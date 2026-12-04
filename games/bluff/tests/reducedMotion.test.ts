import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { auditReducedMotion, rules, stripComments } from "@openparty/game-ui/testing";
import { describe, expect, it } from "vitest";

const UI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "ui");

describe("reduced motion", () => {
  it("keeps every transition and animation inside a no-preference block", () => {
    const report = auditReducedMotion({ uiDir: UI_DIR, minGuarded: 7 });
    expect(report.unguarded).toEqual([]);
    expect(report.directives).toEqual([]);
  });

  it("keeps the banner static under reduced motion (its selector beats the shell's hash-scoped reduce rule)", () => {
    const banner = rules(stripComments(readFileSync(`${UI_DIR}/app.css`, "utf8"))).find(
      (rule) => rule.selector.includes("phase-banner") && rule.media.some((m) => /reduce/.test(m)),
    );
    expect(banner, "app.css has a reduced-motion block for the banner").toBeDefined();
    expect(banner?.decls.display).toBe("grid");
    expect(banner?.decls.opacity).toBe("1");
    expect(banner?.selector).toContain("[aria-hidden");
  });
});
