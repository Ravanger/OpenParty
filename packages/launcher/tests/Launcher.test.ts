import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@colyseus/sdk";
import { type BotConnection, type BotKit, DemoTable } from "@openparty/bots";
import { claimName, resolveRoomCode, waitFor } from "@openparty/client-utils";
import { freePort, ServerProbe } from "@openparty/server/probe";
import { ClientMessage, PROTOCOL_VERSION } from "@openparty/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Launcher } from "../src/Launcher.js";
import { type BrowserSpawner, lanUrls } from "../src/network.js";
import type { PublicUrlProvider } from "../src/PublicUrlProvider.js";
import type { LaunchConfig, LaunchDemo, LaunchPorts } from "../src/types.js";
import { TAP_ROOM, TapState } from "./fixtures/tapGame.js";

const GAME_DIR = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "game");
const IDLE = "setInterval(() => {}, 1000)";
const TIMEOUT = 30_000;

const kit: BotKit<TapState> = {
  roomName: TAP_ROOM,
  stateClass: TapState,
  strategy: { play: (turn) => turn.once("tap", () => turn.act("TAP")) },
};

let ports: LaunchPorts;
let logs: string[];
let opened: string[];
let failures: string[];
let launchers: Launcher<TapState>[];
let blockers: Server[];
let leavers: Array<() => Promise<unknown>>;

const devServer = (port: number): string[] => [
  process.execPath,
  "-e",
  `require('http').createServer((q, s) => s.end('dev')).listen(${port})`,
];

const configOf = (extra: Partial<LaunchConfig<TapState>> = {}): LaunchConfig<TapState> => ({
  gameDir: GAME_DIR,
  name: "Tap",
  ports,
  commands: { server: ["bun", "server.ts"], dev: devServer(ports.clientDev) },
  openBrowser: (url) => opened.push(url),
  log: (line) => logs.push(line),
  ...extra,
});

const launcherOf = (extra: Partial<LaunchConfig<TapState>> = {}): Launcher<TapState> => {
  const made = new Launcher(configOf(extra), (message) => failures.push(message));
  launchers.push(made);
  return made;
};

const quick = { thinkMs: [0, 5], reactMs: [0, 5] } as const;

const isFree = async (port: number): Promise<boolean> =>
  !(await new ServerProbe().canConnect(port));

const waitUntilFree = async (port: number): Promise<void> => {
  for (let i = 0; i < 50 && !(await isFree(port)); ++i) {
    await new Promise((done) => setTimeout(done, 100));
  }
};

beforeEach(async () => {
  ports = {
    game: await freePort(),
    api: await freePort(),
    clientDev: await freePort(),
    production: await freePort(),
  };
  logs = [];
  opened = [];
  failures = [];
  launchers = [];
  blockers = [];
  leavers = [];
});
afterEach(async () => {
  await Promise.allSettled(leavers.map((leave) => leave()));
  for (const each of launchers) await each.stop();
  for (const each of blockers) await new Promise((done) => each.close(done));
});

describe("Launcher", () => {
  it(
    "starts the server and the client dev server, logs Ready and opens the browser",
    async () => {
      await launcherOf().start({ mode: "dev", openBrowser: true });
      const url = `http://localhost:${ports.clientDev}`;
      expect(logs).toContain(`Ready (dev): ${url}`);
      expect(logs).toContain("Game server is ready");
      expect(logs).toContain("Vite is ready");
      expect(logs.some((line) => line.startsWith("Guests on this network"))).toBe(false);
      expect(opened).toEqual([url]);
      expect(await new ServerProbe().isGameServer(ports.game, ports.api)).toBe(true);
    },
    TIMEOUT,
  );

  it(
    "stops every process on stop",
    async () => {
      const launcher = launcherOf();
      await launcher.start({ mode: "dev", openBrowser: false });
      await launcher.stop();
      await waitUntilFree(ports.game);
      await waitUntilFree(ports.clientDev);
      expect(await isFree(ports.game)).toBe(true);
      expect(await isFree(ports.clientDev)).toBe(true);
      expect(failures).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "lists the LAN addresses in host mode and asks the user to open the page without a browser",
    async () => {
      await launcherOf().start({ mode: "host", openBrowser: false });
      const lan = lanUrls(ports.clientDev).map((url) => `Guests on this network: ${url}`);
      expect(logs.filter((line) => line.startsWith("Guests on this network"))).toEqual(lan);
      expect(logs).toContain(`Open http://localhost:${ports.clientDev}`);
      expect(opened).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "opens the API to the LAN in host mode and keeps it loopback otherwise",
    async () => {
      const lan = Object.values(networkInterfaces())
        .flatMap((addresses) => addresses ?? [])
        .find((address) => address.family === "IPv4" && !address.internal)?.address;
      if (lan === undefined) return;
      const probe = new ServerProbe();
      const hosted = launcherOf();
      await hosted.start({ mode: "host", openBrowser: false });
      expect(await probe.canConnect(ports.api, lan)).toBe(true);
      await hosted.stop();
      await waitUntilFree(ports.api);
      await waitUntilFree(ports.game);
      await waitUntilFree(ports.clientDev);
      const dev = launcherOf();
      await dev.start({ mode: "dev", openBrowser: false });
      expect(await probe.canConnect(ports.api, lan)).toBe(false);
    },
    TIMEOUT,
  );

  it(
    "builds and serves the built client in prod",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "launcher-build-"));
      await mkdir(join(dir, "dist"));
      await writeFile(join(dir, "dist", "index.html"), "<h1>built client</h1>");
      const marker = join(dir, "built");
      let launcher: Launcher<TapState> | undefined;
      try {
        launcher = launcherOf({
          gameDir: dir,
          commands: {
            server: ["bun", join(GAME_DIR, "server.ts")],
            build: [
              process.execPath,
              "-e",
              `require('fs').writeFileSync(${JSON.stringify(marker)}, String(process.env.VITE_SAME_ORIGIN ?? ""))`,
            ],
          },
        });
        await launcher.start({ mode: "prod", openBrowser: true });
        expect(existsSync(marker)).toBe(true);
        expect(readFileSync(marker, "utf8")).toBe("1");
        const url = `http://localhost:${ports.production}`;
        expect(opened).toEqual([url]);
        expect(await (await fetch(`${url}/`)).text()).toContain("built client");
        expect(logs.some((line) => line.startsWith("Serving "))).toBe(true);
        expect(logs).toContain(`Ready (prod): ${url}`);
        expect(await new ServerProbe().isGameServer(ports.production, ports.production)).toBe(true);
      } finally {
        await launcher?.stop();
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );

  it(
    "fails when the build fails",
    async () => {
      const launcher = launcherOf({
        commands: {
          server: ["bun", "server.ts"],
          build: [process.execPath, "-e", "process.exit(3)"],
        },
      });
      await expect(launcher.start({ mode: "prod", openBrowser: true })).rejects.toThrow(
        "Building client failed (code 3)",
      );
      expect(await isFree(ports.game)).toBe(true);
    },
    TIMEOUT,
  );

  it(
    "ignores a taken API port in prod mode: the game port serves the client, API and WebSocket",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "launcher-prod-api-"));
      await mkdir(join(dir, "dist"));
      await writeFile(join(dir, "dist", "index.html"), "<h1>built client</h1>");
      const blocker = createServer();
      blockers.push(blocker);
      await new Promise<void>((done) => blocker.listen(ports.api, done));
      let launcher: Launcher<TapState> | undefined;
      try {
        launcher = launcherOf({
          gameDir: dir,
          commands: {
            server: ["bun", join(GAME_DIR, "server.ts")],
            build: [process.execPath, "-e", "0"],
          },
        });
        await launcher.start({ mode: "prod", openBrowser: false });
        const url = `http://localhost:${ports.production}`;
        expect(await (await fetch(`${url}/`)).text()).toContain("built client");
        expect(await new ServerProbe().isGameServer(ports.production, ports.production)).toBe(true);
      } finally {
        await launcher?.stop();
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );

  it(
    "seats bots in a room opened in prod mode",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "launcher-prod-bots-"));
      await mkdir(join(dir, "dist"));
      await writeFile(join(dir, "dist", "index.html"), "<h1>built client</h1>");
      let launcher: Launcher<TapState> | undefined;
      try {
        launcher = launcherOf({
          gameDir: dir,
          bots: { kit, max: 3 },
          commands: {
            server: ["bun", join(GAME_DIR, "server.ts")],
            build: [process.execPath, "-e", "0"],
          },
        });
        await launcher.start({ mode: "prod", openBrowser: true, bots: 1 });
        await waitFor(() => opened.length === 1, "the join link", 10_000);
        const link = new URL(opened[0] ?? "");
        expect(link.origin).toBe(`http://localhost:${ports.production}`);
        const code = link.searchParams.get("code") ?? "";
        expect(code).not.toBe("");
        const roomId = await resolveRoomCode(`http://localhost:${ports.production}`, code);
        const playerId = crypto.randomUUID();
        const room = await new Client(`ws://localhost:${ports.production}`).joinById<TapState>(
          roomId,
          {
            playerId,
            seatSecret: crypto.randomUUID() + crypto.randomUUID(),
            protocolVersion: PROTOCOL_VERSION,
          },
          TapState,
        );
        leavers.push(() => room.leave(true));
        await claimName(room, playerId, "Ann");
        await waitFor(() => logs.includes(`Bot 1 joined ${code}`), "the bot to join", 10_000);
        expect(room.state.players.size).toBe(2);
        await launcher.stop();
      } finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );

  it(
    "opens the TV view of a demo room in prod mode",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "launcher-prod-demo-"));
      await mkdir(join(dir, "dist"));
      await writeFile(join(dir, "dist", "index.html"), "<h1>built client</h1>");
      const demo: LaunchDemo<TapState> = {
        min: 1,
        max: 3,
        create: (options) =>
          new DemoTable<TapState>({
            ...kit,
            ...options,
            bot: { ...options.bot, ...quick },
            isFinished: (state) => state.done,
          }),
      };
      let launcher: Launcher<TapState> | undefined;
      try {
        launcher = launcherOf({
          gameDir: dir,
          demo,
          commands: {
            server: ["bun", join(GAME_DIR, "server.ts")],
            build: [process.execPath, "-e", "0"],
          },
        });
        await launcher.start({ mode: "prod", openBrowser: true, demo: 1 });
        await waitFor(() => logs.includes("Demo finished; Ctrl+C to exit"), "the demo", 20_000);
        const code = new URL(opened[0] ?? "").searchParams.get("tv") ?? "";
        expect(code).not.toBe("");
        expect(opened[0]?.startsWith(`http://localhost:${ports.production}/`)).toBe(true);
      } finally {
        await launcher?.stop();
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );

  it(
    "refuses a taken port before starting anything",
    async () => {
      const blocker = createServer();
      blockers.push(blocker);
      await new Promise<void>((done) => blocker.listen(ports.api, done));
      await expect(launcherOf().start({ mode: "dev", openBrowser: true })).rejects.toThrow(
        `Port ${ports.api} (API) is already in use`,
      );
      expect(await isFree(ports.game)).toBe(true);
      expect(opened).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "fails when the server command exits",
    async () => {
      const launcher = launcherOf({
        commands: { server: [process.execPath, "-e", "process.exit(1)"] },
      });
      await expect(launcher.start({ mode: "dev", openBrowser: true })).rejects.toThrow(
        "game server exited unexpectedly (code 1)",
      );
      expect(failures).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "fails when a service never answers",
    async () => {
      const launcher = launcherOf({
        commands: { server: [process.execPath, "-e", IDLE] },
        readyTimeoutMs: 400,
      });
      await expect(launcher.start({ mode: "dev", openBrowser: true })).rejects.toThrow(
        "Game server did not answer within 0.4s",
      );
    },
    TIMEOUT,
  );

  it(
    "logs through console with a prefix by default",
    async () => {
      const spy = vi.spyOn(console, "log").mockImplementation(() => {});
      try {
        const { log: _log, openBrowser: _open, ...rest } = configOf();
        const launcher = new Launcher(rest, (message) => failures.push(message));
        launchers.push(launcher);
        await launcher.start({ mode: "dev", openBrowser: false });
        expect(spy).toHaveBeenCalledWith(
          `[Launch] Ready (dev): http://localhost:${ports.clientDev}`,
        );
      } finally {
        spy.mockRestore();
      }
    },
    TIMEOUT,
  );

  it(
    "seats bots in a room opened for the human",
    async () => {
      const launcher = launcherOf({ bots: { kit, max: 3 } });
      await launcher.start({ mode: "dev", openBrowser: true, bots: 1 });
      await waitFor(() => opened.length === 1, "the join link", 10_000);
      const link = new URL(opened[0] ?? "");
      expect(link.origin).toBe(`http://localhost:${ports.clientDev}`);
      const code = link.searchParams.get("code") ?? "";
      expect(code).not.toBe("");
      expect(logs).toContain(`Room ${code}: bots join once you have entered your name`);

      const roomId = await resolveRoomCode(`http://localhost:${ports.api}`, code);
      const playerId = crypto.randomUUID();
      const room = await new Client(`ws://localhost:${ports.game}`).joinById<TapState>(
        roomId,
        {
          playerId,
          seatSecret: crypto.randomUUID() + crypto.randomUUID(),
          protocolVersion: PROTOCOL_VERSION,
        },
        TapState,
      );
      leavers.push(() => room.leave(true));
      await claimName(room, playerId, "Ann");
      await waitFor(() => logs.includes(`Bot 1 joined ${code}`), "the bot to join", 10_000);
      expect(room.state.players.size).toBe(2);

      await room.request(ClientMessage.ACTION, { type: "START_GAME" });
      await waitFor(
        () => logs.some((line) => line.startsWith("Bots: Bot 1 TAP")),
        "the bot to act",
        10_000,
      );

      await launcher.stop();
    },
    TIMEOUT,
  );

  it(
    "gives the bots the skill from --bot-skill",
    async () => {
      const skills: number[] = [];
      const launcher = launcherOf({
        bots: {
          kit: {
            roomName: TAP_ROOM,
            stateClass: TapState,
            strategy: { play: (turn) => void skills.push(turn.skill) },
          },
          max: 3,
        },
      });
      await launcher.start({ mode: "dev", openBrowser: true, bots: 1, skill: 0.8 });
      await waitFor(() => opened.length === 1, "the join link", 10_000);
      const code = new URL(opened[0] ?? "").searchParams.get("code") ?? "";
      const roomId = await resolveRoomCode(`http://localhost:${ports.api}`, code);
      const playerId = crypto.randomUUID();
      const room = await new Client(`ws://localhost:${ports.game}`).joinById<TapState>(
        roomId,
        {
          playerId,
          seatSecret: crypto.randomUUID() + crypto.randomUUID(),
          protocolVersion: PROTOCOL_VERSION,
        },
        TapState,
      );
      leavers.push(() => room.leave(true));
      await claimName(room, playerId, "Ann");
      await waitFor(() => skills.length > 0, "the bot to play", 10_000);
      expect(skills.every((skill) => skill === 0.8)).toBe(true);
      await launcher.stop();
    },
    TIMEOUT,
  );

  it(
    "forwards --bot-skill to the demo table and omits it when the flag is absent",
    async () => {
      const seen: Array<BotConnection & { bots: number }> = [];
      const demo: LaunchDemo<TapState> = {
        min: 1,
        max: 3,
        create: (options) => {
          seen.push(options);
          return new DemoTable<TapState>({
            ...kit,
            ...options,
            bot: { ...options.bot, ...quick },
            isFinished: (state) => state.done,
          });
        },
      };
      const withSkill = launcherOf({ demo });
      await withSkill.start({ mode: "dev", openBrowser: false, demo: 1, skill: 0.8 });
      await waitFor(() => seen.length === 1, "the demo table", 10_000);
      expect(seen[0]?.bot?.skill).toBe(0.8);
      await withSkill.stop();
      await waitUntilFree(ports.game);
      await waitUntilFree(ports.api);
      await waitUntilFree(ports.clientDev);

      const plain = launcherOf({ demo });
      await plain.start({ mode: "dev", openBrowser: false, demo: 1 });
      await waitFor(() => seen.length === 2, "the demo table", 10_000);
      expect(seen[1]?.bot?.skill).toBeUndefined();
    },
    TIMEOUT,
  );

  it(
    "opens the TV view of a demo room and reports when the game is over",
    async () => {
      const launcher = launcherOf({
        demo: {
          min: 1,
          max: 3,
          create: (options) =>
            new DemoTable<TapState>({
              ...kit,
              ...options,
              bot: { ...options.bot, ...quick },
              isFinished: (state) => state.done,
            }),
        },
      });
      await launcher.start({ mode: "dev", openBrowser: true, demo: 1 });
      await waitFor(() => logs.includes("Demo finished; Ctrl+C to exit"), "the demo", 20_000);
      const code = new URL(opened[0] ?? "").searchParams.get("tv") ?? "";
      expect(code).not.toBe("");
      expect(logs).toContain(`Demo room ${code}: watch-only, 2 bots play one game`);
    },
    TIMEOUT,
  );

  it(
    "leaves the table before it stops the processes",
    async () => {
      const events: string[] = [];
      class Recording extends DemoTable<TapState> {
        override async leave(): Promise<void> {
          events.push(
            `leave (server up: ${await new ServerProbe().isGameServer(ports.game, ports.api)})`,
          );
          await super.leave();
        }
      }
      const launcher = launcherOf({
        demo: {
          min: 1,
          max: 3,
          create: (options) =>
            new Recording({
              ...kit,
              ...options,
              bot: { ...options.bot, ...quick },
              isFinished: (state) => state.done,
            }),
        },
      });
      await launcher.start({ mode: "dev", openBrowser: false, demo: 1 });
      await waitFor(() => logs.includes("Demo finished; Ctrl+C to exit"), "the demo", 20_000);
      await launcher.stop();
      expect(events).toEqual(["leave (server up: true)"]);
      await waitUntilFree(ports.game);
      expect(await isFree(ports.game)).toBe(true);
    },
    TIMEOUT,
  );

  it(
    "does not wait more than a second for a table that will not leave",
    async () => {
      class Stuck extends DemoTable<TapState> {
        override leave(): Promise<void> {
          return new Promise(() => {});
        }
      }
      const launcher = launcherOf({
        demo: {
          min: 1,
          max: 3,
          create: (options) => new Stuck({ ...kit, ...options, isFinished: (state) => state.done }),
        },
      });
      await launcher.start({ mode: "dev", openBrowser: false, demo: 1 });
      await waitFor(() => logs.some((line) => line.startsWith("Demo room")), "the room", 10_000);
      const began = Date.now();
      await launcher.stop();
      expect(Date.now() - began).toBeLessThan(5000);
    },
    TIMEOUT,
  );

  it(
    "logs when the bots cannot start",
    async () => {
      const broken: BotKit<TapState> = { ...kit, roomName: "no-such-room" };
      await launcherOf({ bots: { kit: broken, max: 3 } }).start({
        mode: "dev",
        openBrowser: false,
        bots: 1,
      });
      await waitFor(
        () => logs.some((line) => line.startsWith("Bots stopped: ")),
        "the log",
        10_000,
      );
    },
    TIMEOUT,
  );

  it(
    "logs when the demo cannot start",
    async () => {
      await launcherOf({
        demo: {
          min: 1,
          max: 3,
          create: () => {
            throw "boom";
          },
        },
      }).start({ mode: "dev", openBrowser: false, demo: 1 });
      await waitFor(() => logs.includes("Demo stopped: boom"), "the log", 10_000);
    },
    TIMEOUT,
  );

  it(
    "refuses bots before starting anything when the config has none",
    async () => {
      await expect(
        launcherOf().start({ mode: "dev", openBrowser: false, bots: 1 }),
      ).rejects.toThrow("Tap has no bots");
      expect(await isFree(ports.game)).toBe(true);
    },
    TIMEOUT,
  );

  it(
    "refuses a demo before starting anything when the config has none",
    async () => {
      await expect(
        launcherOf().start({ mode: "dev", openBrowser: false, demo: 1 }),
      ).rejects.toThrow("Tap has no demo");
      expect(await isFree(ports.game)).toBe(true);
    },
    TIMEOUT,
  );

  it(
    "reports a service that dies after the launch through onFailure",
    async () => {
      const dying = [
        process.execPath,
        "-e",
        `require('http').createServer((q, s) => s.end('dev')).listen(${ports.clientDev}); setTimeout(() => process.exit(2), 3000)`,
      ];
      await launcherOf({
        commands: { server: ["bun", "server.ts"], dev: dying },
      }).start({ mode: "dev", openBrowser: false });
      expect(failures).toEqual([]);
      await waitFor(() => failures.length > 0, "the failure", 10_000);
      expect(failures).toEqual(["Vite dev server exited unexpectedly (code 2)"]);
    },
    TIMEOUT,
  );

  it(
    "tells the user to open the page when the browser cannot start",
    async () => {
      const { openBrowser: _open, ...rest } = configOf();
      const spawnFn: BrowserSpawner = () => ({
        on: (_event, listener) => listener(),
        unref: () => undefined,
      });
      const launcher = new Launcher(rest, (message) => failures.push(message), spawnFn);
      launchers.push(launcher);
      await launcher.start({ mode: "dev", openBrowser: true });
      expect(logs).toContain(
        `Could not open a browser. Open http://localhost:${ports.clientDev} yourself.`,
      );
    },
    TIMEOUT,
  );

  it(
    "cancels its timeout when the table leaves in time",
    async () => {
      const launcher = launcherOf({
        demo: {
          min: 1,
          max: 3,
          create: (options) =>
            new DemoTable<TapState>({
              ...kit,
              ...options,
              bot: { ...options.bot, ...quick },
              isFinished: (state) => state.done,
            }),
        },
      });
      await launcher.start({ mode: "dev", openBrowser: false, demo: 1 });
      await waitFor(() => logs.some((line) => line.startsWith("Demo room")), "the room", 10_000);
      const started = vi.spyOn(globalThis, "setTimeout");
      const cleared = vi.spyOn(globalThis, "clearTimeout");
      try {
        await launcher.stop();
        const index = started.mock.calls.findIndex(([, delay]) => delay === 1000);
        expect(index).toBeGreaterThanOrEqual(0);
        expect(cleared).toHaveBeenCalledWith(started.mock.results[index]?.value);
      } finally {
        started.mockRestore();
        cleared.mockRestore();
      }
    },
    TIMEOUT,
  );
});

describe("Launcher --online", () => {
  const fakeProvider = (url: string) => {
    const stop = vi.fn();
    const start = vi.fn(async (_localPort: number) => ({ url, stop }));
    const provider: PublicUrlProvider = { name: "fake", start };
    return { provider, start, stop };
  };

  const prodOnline = async (
    fake: { provider: PublicUrlProvider },
    extra: Partial<LaunchConfig<TapState>> = {},
  ) => {
    const dir = await mkdtemp(join(tmpdir(), "launcher-online-"));
    await mkdir(join(dir, "dist"));
    await writeFile(join(dir, "dist", "index.html"), "<h1>built client</h1>");
    const launcher = launcherOf({
      gameDir: dir,
      commands: {
        server: ["bun", join(GAME_DIR, "server.ts")],
        build: [process.execPath, "-e", "0"],
      },
      publicUrlProvider: fake.provider,
      ...extra,
    });
    return { dir, launcher };
  };

  it(
    "passes the local port to the provider and opens the public URL",
    async () => {
      const fake = fakeProvider("https://fake-tunnel.example.test");
      const { dir, launcher } = await prodOnline(fake);
      try {
        await launcher.start({ mode: "prod", openBrowser: true, online: true });
        expect(fake.start).toHaveBeenCalledWith(ports.production);
        expect(opened).toEqual(["https://fake-tunnel.example.test"]);
        expect(logs).toContain("Ready (prod): https://fake-tunnel.example.test");
        expect(logs).toContain("Public URL: https://fake-tunnel.example.test");
        expect(logs.some((line) => line.startsWith("Online: guests need no account"))).toBe(true);
        expect(logs.some((line) => line.startsWith("Guests on this network"))).toBe(true);
        expect(logs).toContain("Press Ctrl+C to stop");
        await launcher.stop();
      } finally {
        await launcher.stop();
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
      expect(fake.stop).toHaveBeenCalled();
    },
    TIMEOUT,
  );

  it(
    "opens the public join link in the browser with --bots",
    async () => {
      const fake = fakeProvider("https://fake-tunnel.example.test");
      const { dir, launcher } = await prodOnline(fake, { bots: { kit, max: 3 } });
      try {
        await launcher.start({ mode: "prod", openBrowser: true, bots: 1, online: true });
        await waitFor(() => opened.length === 1, "the join link", 10_000);
        const link = new URL(opened[0] ?? "");
        expect(link.origin).toBe("https://fake-tunnel.example.test");
        expect(link.searchParams.get("code")).not.toBe("");
        expect(logs).toContain(
          `Room ${link.searchParams.get("code")}: bots join once you have entered your name`,
        );
        await launcher.stop();
      } finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );

  it(
    "opens the public TV link in the browser with --demo",
    async () => {
      const demo: LaunchDemo<TapState> = {
        min: 1,
        max: 3,
        create: (options) =>
          new DemoTable<TapState>({
            ...kit,
            ...options,
            bot: { ...options.bot, ...quick },
            isFinished: (state) => state.done,
          }),
      };
      const fake = fakeProvider("https://fake-tunnel.example.test");
      const { dir, launcher } = await prodOnline(fake, { demo });
      try {
        await launcher.start({ mode: "prod", openBrowser: true, demo: 1, online: true });
        await waitFor(() => opened.length === 1, "the TV link", 10_000);
        const link = new URL(opened[0] ?? "");
        expect(link.origin).toBe("https://fake-tunnel.example.test");
        expect(link.searchParams.get("tv")).not.toBe("");
        await launcher.stop();
      } finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );

  it(
    "rejects start with the provider's error and leaves nothing running",
    async () => {
      const provider: PublicUrlProvider = {
        name: "failing",
        start: async () => {
          throw new Error("tunnel refused");
        },
      };
      const { dir, launcher } = await prodOnline({ provider });
      try {
        await expect(
          launcher.start({ mode: "prod", openBrowser: false, online: true }),
        ).rejects.toThrow("tunnel refused");
        await launcher.stop();
      } finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );

  it(
    "stops the tunnel when a later step fails after it started",
    async () => {
      const fake = fakeProvider("https://fake-tunnel.example.test");
      const dir = await mkdtemp(join(tmpdir(), "launcher-online-fail-"));
      await mkdir(join(dir, "dist"));
      await writeFile(join(dir, "dist", "index.html"), "<h1>built client</h1>");
      const launcher = launcherOf({
        gameDir: dir,
        commands: {
          server: ["bun", join(GAME_DIR, "server.ts")],
          build: [process.execPath, "-e", "0"],
        },
        openBrowser: () => {
          throw new Error("browser failed");
        },
        publicUrlProvider: fake.provider,
      });
      try {
        await expect(
          launcher.start({ mode: "prod", openBrowser: true, online: true }),
        ).rejects.toThrow("browser failed");
        expect(fake.stop).toHaveBeenCalled();
      } finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );

  it(
    "stops the tunnel when the launcher stops with a tunnel running",
    async () => {
      const fake = fakeProvider("https://fake-tunnel.example.test");
      const { dir, launcher } = await prodOnline(fake);
      try {
        await launcher.start({ mode: "prod", openBrowser: false, online: true });
        await launcher.stop();
        expect(fake.stop).toHaveBeenCalled();
      } finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );

  it(
    "killNow stops the tunnel synchronously",
    async () => {
      const fake = fakeProvider("https://fake-tunnel.example.test");
      const { dir, launcher } = await prodOnline(fake);
      try {
        await launcher.start({ mode: "prod", openBrowser: false, online: true });
        launcher.killNow();
        expect(fake.stop).toHaveBeenCalled();
      } finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );

  it(
    "rejects an online start when the registry knows no such provider",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "launcher-online-unknown-"));
      await mkdir(join(dir, "dist"));
      await writeFile(join(dir, "dist", "index.html"), "<h1>built client</h1>");
      const launcher = launcherOf({
        gameDir: dir,
        commands: {
          server: ["bun", join(GAME_DIR, "server.ts")],
          build: [process.execPath, "-e", "0"],
        },
      });
      try {
        await expect(
          launcher.start({ mode: "prod", openBrowser: false, online: "no-such-provider" }),
        ).rejects.toThrow(/Unknown provider "no-such-provider"/);
      } finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );

  it(
    "keeps the launcher running when the tunnel stop fails",
    async () => {
      const stop = vi.fn(async () => {
        throw new Error("stop failed");
      });
      const provider: PublicUrlProvider = {
        name: "fake",
        start: async () => ({ url: "https://fake-tunnel.example.test", stop }),
      };
      const { dir, launcher } = await prodOnline({ provider });
      try {
        await launcher.start({ mode: "prod", openBrowser: false, online: true });
        await expect(launcher.stop()).resolves.toBeUndefined();
      } finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );

  it(
    "tolerates a tunnel stop that rejects during killNow",
    async () => {
      const stop = vi.fn(async () => {
        throw new Error("stop failed");
      });
      const provider: PublicUrlProvider = {
        name: "fake",
        start: async () => ({ url: "https://fake-tunnel.example.test", stop }),
      };
      const { dir, launcher } = await prodOnline({ provider });
      try {
        await launcher.start({ mode: "prod", openBrowser: false, online: true });
        launcher.killNow();
        await new Promise((done) => setTimeout(done, 50));
        expect(stop).toHaveBeenCalled();
      } finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );
  it(
    "does not restart a tunnel that dies before the launch is started",
    async () => {
      const stop = vi.fn();
      let starts = 0;
      const provider: PublicUrlProvider = {
        name: "fake",
        start: async () => {
          starts += 1;
          provider.onEnded?.("cloudflared exited unexpectedly (code 3)");
          return { url: "https://fake-tunnel.example.test", stop };
        },
      };
      const { dir, launcher } = await prodOnline({ provider });
      try {
        await launcher.start({ mode: "prod", openBrowser: false, online: true });
        await new Promise((done) => setTimeout(done, 50));
        expect(starts).toBe(1);
        expect(failures).toEqual([]);
        await launcher.stop();
      } finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );
});

describe("Launcher tunnel restart", () => {
  const restartableProvider = () => {
    let urls = 0;
    const stop = vi.fn();
    const start = vi.fn(async () => {
      urls += 1;
      return { url: `https://fake-tunnel-${urls}.example.test`, stop };
    });
    const provider: PublicUrlProvider = { name: "fake", start };
    return { provider, start, stop };
  };

  const restartLauncher = async (
    provider: PublicUrlProvider,
    extra: Partial<LaunchConfig<TapState>> = {},
  ) => {
    const dir = await mkdtemp(join(tmpdir(), "launcher-online-restart-"));
    await mkdir(join(dir, "dist"));
    await writeFile(join(dir, "dist", "index.html"), "<h1>built client</h1>");
    const launcher = launcherOf({
      gameDir: dir,
      commands: {
        server: ["bun", join(GAME_DIR, "server.ts")],
        build: [process.execPath, "-e", "0"],
      },
      publicUrlProvider: provider,
      tunnelRetryDelayMs: 1,
      ...extra,
    });
    return { dir, launcher };
  };

  it(
    "restarts a dying tunnel, logs the new URL and re-prints the join URL",
    async () => {
      const fake = restartableProvider();
      const { dir, launcher } = await restartLauncher(fake.provider);
      try {
        await launcher.start({ mode: "prod", openBrowser: true, online: true });
        expect(opened).toEqual(["https://fake-tunnel-1.example.test"]);
        fake.provider.onEnded?.("cloudflared exited unexpectedly (code 3)");
        await waitFor(
          () => logs.some((line) => line.startsWith("Link changed:")),
          "the link-changed log",
          10_000,
        );
        expect(logs).toContain("Link changed: https://fake-tunnel-2.example.test");
        expect(
          logs.some((line) => line.includes("Public URL: https://fake-tunnel-2.example.test")),
        ).toBe(true);
        // the join URL is re-printed through the same show path the initial launch used
        expect(opened[opened.length - 1]).toBe("https://fake-tunnel-2.example.test");
        // a tunnel death is not a fatal failure
        expect(failures).toEqual([]);
        await launcher.stop();
      } finally {
        await launcher.stop();
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );

  it(
    "stops retrying after a bounded number of attempts and tells the host",
    async () => {
      let calls = 0;
      const start = vi.fn(async () => {
        calls += 1;
        if (calls === 1) {
          return { url: "https://fake-tunnel-1.example.test", stop: vi.fn() };
        }
        throw new Error("tunnel refused");
      });
      const provider: PublicUrlProvider = { name: "fake", start };
      const { dir, launcher } = await restartLauncher(provider);
      try {
        await launcher.start({ mode: "prod", openBrowser: false, online: true });
        provider.onEnded?.("cloudflared exited unexpectedly (code 3)");
        await waitFor(
          () => logs.some((line) => line.includes("Tunnel is down")),
          "the give-up log",
          10_000,
        );
        expect(start.mock.calls.length).toBe(4); // initial + 3 bounded attempts
        expect(failures).toEqual([]);
        await launcher.stop();
      } finally {
        await launcher.stop();
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );

  it(
    "falls back to the default retry delay when the config gives none",
    async () => {
      const fake = restartableProvider();
      const dir = await mkdtemp(join(tmpdir(), "launcher-online-restart-default-"));
      await mkdir(join(dir, "dist"));
      await writeFile(join(dir, "dist", "index.html"), "<h1>built client</h1>");
      const launcher = launcherOf({
        gameDir: dir,
        commands: {
          server: ["bun", join(GAME_DIR, "server.ts")],
          build: [process.execPath, "-e", "0"],
        },
        publicUrlProvider: fake.provider,
      });
      try {
        await launcher.start({ mode: "prod", openBrowser: false, online: true });
        fake.provider.onEnded?.("cloudflared exited unexpectedly (code 3)");
        await waitFor(
          () => logs.some((line) => line.startsWith("Link changed:")),
          "the link-changed log",
          10_000,
        );
        expect(logs).toContain("Link changed: https://fake-tunnel-2.example.test");
        await launcher.stop();
      } finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );

  it(
    "ignores a tunnel death that fires after the launch has stopped",
    async () => {
      const fake = restartableProvider();
      const { dir, launcher } = await restartLauncher(fake.provider);
      try {
        await launcher.start({ mode: "prod", openBrowser: false, online: true });
        await launcher.stop();
        fake.provider.onEnded?.("cloudflared exited unexpectedly (code 3)");
        await new Promise((done) => setTimeout(done, 100));
        expect(fake.start).toHaveBeenCalledTimes(1);
        expect(logs.some((line) => line.startsWith("Link changed:"))).toBe(false);
      } finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );

  it(
    "ignores a tunnel death that fires while a restart is in flight",
    async () => {
      const fake = restartableProvider();
      const { dir, launcher } = await restartLauncher(fake.provider, { tunnelRetryDelayMs: 200 });
      try {
        await launcher.start({ mode: "prod", openBrowser: false, online: true });
        fake.provider.onEnded?.("cloudflared exited unexpectedly (code 3)");
        await waitFor(
          () => logs.some((line) => line.includes("restarting (attempt 1")),
          "the restart",
          10_000,
        );
        // The first restart is mid-backoff now; a second death is ignored (there is no tunnel).
        fake.provider.onEnded?.("cloudflared exited unexpectedly (code 4)");
        await waitFor(
          () => logs.some((line) => line.startsWith("Link changed:")),
          "the link-changed log",
          10_000,
        );
        expect(fake.start).toHaveBeenCalledTimes(2); // initial + one restart
        await launcher.stop();
      } finally {
        await launcher.stop();
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );

  it(
    "stops the restart when the launcher stops during the backoff",
    async () => {
      const fake = restartableProvider();
      const { dir, launcher } = await restartLauncher(fake.provider, { tunnelRetryDelayMs: 200 });
      try {
        await launcher.start({ mode: "prod", openBrowser: false, online: true });
        fake.provider.onEnded?.("cloudflared exited unexpectedly (code 3)");
        await waitFor(
          () => logs.some((line) => line.includes("restarting (attempt 1")),
          "the restart",
          10_000,
        );
        await launcher.stop();
        await new Promise((done) => setTimeout(done, 350));
        expect(fake.start).toHaveBeenCalledTimes(1); // no restart ran past the stop
        expect(logs.some((line) => line.startsWith("Link changed:"))).toBe(false);
      } finally {
        await launcher.stop();
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );

  it(
    "stops the restart when the launcher stops while the tunnel is starting",
    async () => {
      let calls = 0;
      let resolveStart: (value: { url: string; stop: () => void }) => void = () => undefined;
      const provider: PublicUrlProvider = {
        name: "fake",
        start: (_localPort: number) => {
          calls += 1;
          if (calls === 1) {
            return Promise.resolve({ url: "https://fake-tunnel-1.example.test", stop: vi.fn() });
          }
          return new Promise<{ url: string; stop: () => void }>((resolve) => {
            resolveStart = resolve;
          });
        },
      };
      const { dir, launcher } = await restartLauncher(provider);
      try {
        await launcher.start({ mode: "prod", openBrowser: false, online: true });
        provider.onEnded?.("cloudflared exited unexpectedly (code 3)");
        await waitFor(() => calls === 2, "the restart to start the tunnel", 10_000);
        const stopped = launcher.stop();
        resolveStart({
          url: "https://fake-tunnel-2.example.test",
          stop: async () => {
            throw new Error("stop failed");
          },
        });
        await stopped;
        await new Promise((done) => setTimeout(done, 50));
        expect(logs.some((line) => line.startsWith("Link changed:"))).toBe(false);
        expect(calls).toBe(2); // initial + one restart, no third attempt
      } finally {
        await launcher.stop();
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );

  it(
    "shows the live tunnel URL when the tunnel restarts while the table is opening",
    async () => {
      const fake = restartableProvider();
      const { dir, launcher } = await restartLauncher(fake.provider, {
        bots: { kit, max: 3 },
      });
      try {
        await launcher.start({ mode: "prod", openBrowser: true, bots: 1, online: true });
        // The bots table is opening in the background right now; kill the tunnel mid-open.
        // Whether the restart lands before or after the table registers, the last link shown
        // must be built from the live tunnel, never from the captured original URL.
        fake.provider.onEnded?.("cloudflared exited unexpectedly (code 3)");
        await waitFor(
          () => logs.some((line) => line.startsWith("Link changed:")),
          "the restart",
          10_000,
        );
        await waitFor(() => opened.length >= 2, "the re-printed join link", 10_000);
        const last = new URL(opened[opened.length - 1] ?? "");
        expect(last.origin).toBe("https://fake-tunnel-2.example.test");
        const code = last.searchParams.get("code") ?? "";
        expect(code).not.toBe("");
        await launcher.stop();
      } finally {
        await launcher.stop();
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );

  it(
    "re-prints the QR-linked join URL after a tunnel restart with --bots",
    async () => {
      const fake = restartableProvider();
      const { dir, launcher } = await restartLauncher(fake.provider, {
        bots: { kit, max: 3 },
      });
      try {
        await launcher.start({ mode: "prod", openBrowser: true, bots: 1, online: true });
        await waitFor(() => opened.length === 1, "the join link", 10_000);
        const first = new URL(opened[0] ?? "");
        expect(first.origin).toBe("https://fake-tunnel-1.example.test");
        const code = first.searchParams.get("code");
        fake.provider.onEnded?.("cloudflared exited unexpectedly (code 3)");
        await waitFor(() => opened.length === 2, "the re-printed join link", 10_000);
        const second = new URL(opened[1] ?? "");
        expect(second.origin).toBe("https://fake-tunnel-2.example.test");
        expect(second.searchParams.get("code")).toBe(code);
        expect(logs).toContain(`Link changed: https://fake-tunnel-2.example.test`);
        await launcher.stop();
      } finally {
        await launcher.stop();
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );

  it(
    "restarts even when the dead handle refuses to stop",
    async () => {
      const stop = vi.fn(async () => {
        throw new Error("stop failed");
      });
      let urls = 0;
      const start = vi.fn(async () => {
        urls += 1;
        return { url: `https://fake-tunnel-${urls}.example.test`, stop };
      });
      const provider: PublicUrlProvider = { name: "fake", start };
      const dir = await mkdtemp(join(tmpdir(), "launcher-online-restart-stop-fail-"));
      await mkdir(join(dir, "dist"));
      await writeFile(join(dir, "dist", "index.html"), "<h1>built client</h1>");
      const launcher = launcherOf({
        gameDir: dir,
        commands: {
          server: ["bun", join(GAME_DIR, "server.ts")],
          build: [process.execPath, "-e", "0"],
        },
        publicUrlProvider: provider,
        tunnelRetryDelayMs: 1,
      });
      try {
        await launcher.start({ mode: "prod", openBrowser: false, online: true });
        provider.onEnded?.("cloudflared exited unexpectedly (code 3)");
        await waitFor(
          () => logs.some((line) => line.startsWith("Link changed:")),
          "the link-changed log",
          10_000,
        );
        expect(logs).toContain("Link changed: https://fake-tunnel-2.example.test");
        await launcher.stop();
      } finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );

  it(
    "keeps the game server alive when the tunnel is down",
    async () => {
      const fake = restartableProvider();
      const { dir, launcher } = await restartLauncher(fake.provider);
      try {
        await launcher.start({ mode: "prod", openBrowser: false, online: true });
        fake.provider.onEnded?.("cloudflared exited unexpectedly (code 3)");
        await waitFor(
          () => logs.some((line) => line.startsWith("Link changed:")),
          "the link-changed log",
          10_000,
        );
        expect(await new ServerProbe().isGameServer(ports.production, ports.production)).toBe(true);
        await launcher.stop();
      } finally {
        await launcher.stop();
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    TIMEOUT,
  );
});
