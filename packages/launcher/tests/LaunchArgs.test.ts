import { describe, expect, it } from "vitest";
import { parseLaunchArgs } from "../src/LaunchArgs.js";
import type { LaunchConfig, LaunchDemo } from "../src/types.js";
import { TapState } from "./fixtures/tapGame.js";

const kit = { roomName: "tap", stateClass: TapState, strategy: { play: () => {} } };
const demoOf = (min: number, max: number): LaunchDemo<TapState> => ({
  min,
  max,
  create: () => {
    throw new Error("not used");
  },
});
const full: LaunchConfig<TapState> = {
  gameDir: ".",
  name: "Tap",
  bots: { kit, max: 7 },
  demo: demoOf(2, 7),
};
const botsOnly: LaunchConfig<TapState> = { gameDir: ".", name: "Tap", bots: { kit, max: 7 } };
const demoOnly: LaunchConfig<TapState> = { gameDir: ".", name: "Tap", demo: demoOf(2, 7) };
const plain: LaunchConfig<TapState> = { gameDir: ".", name: "Tap" };

const value = (argv: string[], config = full) => {
  const parsed = parseLaunchArgs(argv, config);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
};
const error = (argv: string[], config = full) => {
  const parsed = parseLaunchArgs(argv, config);
  if (parsed.ok) throw new Error("expected a refusal");
  return parsed.error;
};

describe("parseLaunchArgs", () => {
  it("defaults to dev with the browser on", () => {
    expect(value([])).toEqual({ mode: "dev", openBrowser: true });
  });

  it("reads the mode and --no-browser", () => {
    expect(value(["host", "--no-browser"])).toEqual({ mode: "host", openBrowser: false });
    expect(value(["prod"])).toEqual({ mode: "prod", openBrowser: true });
  });

  it("reads --bots with its default and an explicit count", () => {
    expect(value(["--bots"]).bots).toBe(3);
    expect(value(["--bots=7"]).bots).toBe(7);
    expect(value(["--bots"], { ...full, bots: { kit, max: 7, default: 5 } }).bots).toBe(5);
  });

  it("reads --demo with a clamped default and an explicit count", () => {
    expect(value(["--demo"]).demo).toBe(3);
    expect(value(["--demo=2"]).demo).toBe(2);
    expect(value(["--demo"], { ...full, demo: demoOf(4, 7) }).demo).toBe(4);
    expect(value(["--demo"], { ...full, demo: demoOf(1, 2) }).demo).toBe(2);
  });

  it("builds the usage from the config's ranges", () => {
    expect(error(["--bots=8"])).toBe(
      "Usage: launch [dev|host|prod] [--no-browser] [--online[=provider]] [--bots[=1..7] | --demo[=2..7]] [--bot-skill=0..1]",
    );
    expect(error(["--bots=0"], botsOnly)).toBe(
      "Usage: launch [dev|host|prod] [--no-browser] [--online[=provider]] [--bots[=1..7]] [--bot-skill=0..1]",
    );
    expect(error(["x"], demoOnly)).toBe(
      "Usage: launch [dev|host|prod] [--no-browser] [--online[=provider]] [--demo[=2..7]] [--bot-skill=0..1]",
    );
    expect(error(["x"], plain)).toBe(
      "Usage: launch [dev|host|prod] [--no-browser] [--online[=provider]]",
    );
  });

  it("refuses counts out of range or not integers", () => {
    expect(error(["--bots=8"])).toContain("Usage");
    expect(error(["--bots=0"])).toContain("Usage");
    expect(error(["--bots=x"])).toContain("Usage");
    expect(error(["--demo=1"])).toContain("Usage");
    expect(error(["--demo=8"])).toContain("Usage");
  });

  it("refuses --bots and --demo together", () => {
    expect(error(["--bots", "--demo"])).toBe(
      "--demo and --bots cannot be combined: --demo opens its own watch-only room.",
    );
  });

  it("refuses --bots or --demo the game does not support", () => {
    expect(error(["--bots"], plain)).toContain("Usage");
    expect(error(["--demo"], plain)).toContain("Usage");
  });

  it("refuses an unknown mode, two positionals and an unknown flag", () => {
    expect(error(["nope"])).toContain("Usage");
    expect(error(["dev", "host"])).toContain("Usage");
    expect(error(["--verbose"])).toContain("Usage");
  });

  it("reads --bot-skill with --bots and with --demo, at both ends of the range", () => {
    expect(value(["--bots", "--bot-skill=0.8"]).skill).toBe(0.8);
    expect(value(["--demo=2", "--bot-skill=0"]).skill).toBe(0);
    expect(value(["--bots=7", "--bot-skill=1"]).skill).toBe(1);
  });

  it("keeps the skill out when --bot-skill is omitted", () => {
    expect(value(["--bots"]).skill).toBeUndefined();
    expect(value(["--demo"]).skill).toBeUndefined();
  });

  it.each([
    ["above one", "--bot-skill=1.5"],
    ["below zero", "--bot-skill=-0.1"],
    ["a non-number", "--bot-skill=x"],
    ["an empty value", "--bot-skill="],
    ["a bare flag", "--bot-skill"],
  ])("refuses %s with the usage", (_name, flag) => {
    expect(error(["--bots", flag])).toContain("Usage");
  });

  it("refuses --bot-skill without a bot table and on a game with no bots", () => {
    expect(error(["--bot-skill=0.5"])).toContain("Usage");
    expect(error(["--bot-skill=0.5"], plain)).toContain("Usage");
  });
});

describe("--online", () => {
  it("parses a bare --online and forces prod mode", () => {
    expect(value(["--online"])).toEqual({ mode: "prod", openBrowser: true, online: true });
    expect(value(["--online", "--no-browser"])).toEqual({
      mode: "prod",
      openBrowser: false,
      online: true,
    });
  });

  it("parses --online=<provider> with an explicit prod mode", () => {
    expect(value(["prod", "--online=cloudflared"])).toEqual({
      mode: "prod",
      openBrowser: true,
      online: "cloudflared",
    });
  });

  it("refuses --online with dev or host modes", () => {
    expect(error(["dev", "--online"])).toContain("--online");
    expect(error(["host", "--online"])).toContain("--online");
  });

  it("refuses an unknown provider and lists the known ones", () => {
    const refusal = error(["--online=ngrok"]);
    expect(refusal).toContain("ngrok");
    expect(refusal).toContain("cloudflared");
  });

  it("combines --online with --bots and --demo", () => {
    expect(value(["--online", "--bots=2"])).toEqual({
      mode: "prod",
      openBrowser: true,
      online: true,
      bots: 2,
    });
    expect(value(["--online=cloudflared", "--demo=2"])).toMatchObject({
      mode: "prod",
      online: "cloudflared",
      demo: 2,
    });
  });

  it("is listed in the usage line", () => {
    expect(error(["--verbose"])).toContain("[--online[=provider]]");
  });
});

describe("--online with an injected provider", () => {
  it("accepts the injected provider's name and the bare flag", () => {
    const injected = { name: "custom", start: async () => ({ url: "https://x", stop() {} }) };
    const config = { ...plain, publicUrlProvider: injected };
    expect(value(["--online=custom"], config).online).toBe("custom");
    expect(value(["--online"], config).online).toBe(true);
  });
});
