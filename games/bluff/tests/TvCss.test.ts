import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cssFiles, rules } from "@openparty/game-ui/testing";
import { render } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../ui/App.svelte";
import { connectedClient } from "./helpers/client.js";

const UI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "ui");

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("TV CSS", () => {
  it("scales TV text through the scale tokens, never through raw sizes", () => {
    const files = cssFiles(UI_DIR);
    let fontSizes = 0;
    for (const { file, css } of files) {
      for (const rule of rules(css)) {
        if (!rule.selector.includes("main.tv")) continue;
        const size = rule.decls["font-size"];
        if (size === undefined) continue;
        fontSizes += 1;
        expect(size, `${file} ${rule.selector}`).toContain("--fs-");
      }
    }
    expect(fontSizes).toBeGreaterThan(0);
  });

  it("never lets the TV view scroll", () => {
    const files = cssFiles(UI_DIR);
    for (const { file, css } of files) {
      for (const rule of rules(css)) {
        if (!rule.selector.includes("main.tv")) continue;
        expect(rule.decls.overflow, `${file} ${rule.selector}`).toBeUndefined();
        expect(rule.decls["overflow-y"], `${file} ${rule.selector}`).toBeUndefined();
      }
    }
  });

  it("keeps the header and the game view out of the outer 5% overscan band", () => {
    const c = connectedClient({}, "Voting");
    c.state.players.delete(c.manager.playerId);
    const { container } = render(App, { manager: c.manager });
    const main = container.querySelector("main.tv");
    if (main === null) throw new Error("the TV shell did not render");
    const header = main.querySelector("header");
    const view = main.querySelector(".game-view");
    if (header === null || view === null) throw new Error("the TV chrome did not render");
    // 7vw >= 5% of the viewport width and 7vh/6vh >= 5% of its height, at any TV resolution
    expect(getComputedStyle(header).paddingTop).toBe("7vh");
    expect(getComputedStyle(header).paddingLeft).toBe("7vw");
    expect(getComputedStyle(header).paddingRight).toBe("7vw");
    expect(getComputedStyle(view).paddingLeft).toBe("7vw");
    expect(getComputedStyle(view).paddingRight).toBe("7vw");
    expect(getComputedStyle(view).paddingBottom).toBe("6vh");
  });
});
