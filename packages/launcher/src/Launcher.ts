import { spawn } from "node:child_process";
import { join } from "node:path";
import { type BotConnection, type BotOptions, BotTable, type DemoTable } from "@openparty/bots";
import { joinUrl, tvUrl } from "@openparty/client-utils";
import { ServerProbe } from "@openparty/server/probe";
import type { BaseGameState } from "@openparty/shared/schema";
import type { LaunchArgs, LaunchMode } from "./LaunchArgs.js";
import { type BrowserSpawner, lanUrls, openBrowser } from "./network.js";
import { ProcessGroup } from "./ProcessGroup.js";
import type { PublicUrlHandle } from "./PublicUrlProvider.js";
import { DEFAULT_PORTS } from "./ports.js";
import { DEFAULT_PROVIDER, resolvePublicUrlProvider } from "./providers/index.js";
import type { LaunchBots, LaunchCommands, LaunchConfig, LaunchDemo, LaunchPorts } from "./types.js";

const DEFAULT_READY_TIMEOUT_MS = 30_000;
const POLL_MS = 200;
const LEAVE_TIMEOUT_MS = 1000;

/** The child-process commands the launcher runs by default; Vite is pinned to the dev client port next to `--strictPort`. */
export const defaultCommands = (ports: LaunchPorts): LaunchCommands => ({
  server: [process.execPath, "server.ts"],
  dev: [process.execPath, "run", "dev", "--strictPort", "--port", String(ports.clientDev)],
  build: [process.execPath, "run", "build"],
});

/** Runs a game's server, API and client, and optionally a bot table, from one config. */
export class Launcher<TState extends BaseGameState> {
  private readonly ports: LaunchPorts;
  private readonly commands: LaunchCommands;
  private readonly readyTimeoutMs: number;
  private readonly open: (url: string) => void;
  private readonly log: (line: string) => void;
  private readonly processes: ProcessGroup;
  private readonly probe = new ServerProbe();
  private readonly onTunnelFailure: (message: string) => void;
  private table: { leave(): Promise<void> } | undefined;
  private tunnel: PublicUrlHandle | undefined;
  private failure: string | undefined;
  private started = false;

  /** `onFailure` hears about a service that dies once `start` has resolved; a failure while starting rejects `start` instead. `spawnFn` opens the browser when the config has no opener. */
  constructor(
    private readonly config: LaunchConfig<TState>,
    onFailure: (message: string) => void,
    spawnFn: BrowserSpawner = spawn,
  ) {
    this.ports = { ...DEFAULT_PORTS, ...config.ports };
    this.commands = { ...defaultCommands(this.ports), ...config.commands };
    this.readyTimeoutMs = config.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
    this.log = config.log ?? ((line) => console.log(`[Launch] ${line}`));
    this.open =
      config.openBrowser ??
      ((url) =>
        openBrowser(url, {
          spawnFn,
          onError: () => this.log(`Could not open a browser. Open ${url} yourself.`),
        }));
    this.processes = new ProcessGroup((message) => {
      this.failure = message;
      if (this.started) onFailure(message);
    });
    this.onTunnelFailure = (message) => {
      if (this.started) onFailure(message);
    };
  }

  /** Resolves once the game is being served; bots and the demo carry on in the background. */
  async start(args: LaunchArgs): Promise<void> {
    const { mode } = args;
    const singleOrigin = mode === "prod";
    const botsRun =
      args.bots === undefined
        ? undefined
        : { bots: this.require(this.config.bots, "bots"), count: args.bots };
    const demoRun =
      args.demo === undefined
        ? undefined
        : { demo: this.require(this.config.demo, "demo"), count: args.demo };
    const gamePort = singleOrigin ? this.ports.production : this.ports.game;
    const clientPort = singleOrigin ? this.ports.production : this.ports.clientDev;
    await this.assertPortsFree({
      "game server": gamePort,
      // Single-origin prod serves the client, the code API and the WebSocket on the game port.
      ...(singleOrigin ? {} : { API: this.ports.api }),
      client: clientPort,
    });
    if (singleOrigin) {
      this.log("Building client...");
      // The client is built against the single-origin flag; at runtime it derives both endpoints from window.location.origin.
      await this.processes.run("Building client", this.commands.build, this.config.gameDir, {
        VITE_SAME_ORIGIN: "1",
      });
    }
    await this.startGameServer(mode, gamePort, singleOrigin);
    if (!singleOrigin) await this.startClientDev();

    let tunnel: PublicUrlHandle | undefined;
    if (args.online !== undefined) {
      tunnel = await this.startTunnel(args.online, gamePort);
    }
    const url = tunnel !== undefined ? tunnel.url : `http://localhost:${clientPort}`;
    this.started = true;
    try {
      this.log(`Ready (${mode}): ${url}`);
      if (tunnel !== undefined) {
        this.log(
          "Online: guests need no account, but anyone with the link can reach the room — and the link changes every run.",
        );
      }
      if (mode !== "dev") {
        for (const lan of lanUrls(clientPort)) this.log(`Guests on this network: ${lan}`);
      }
      this.log("Press Ctrl+C to stop");
      const connection = this.connection(
        args.skill,
        gamePort,
        singleOrigin ? gamePort : this.ports.api,
      );
      if (demoRun) {
        this.startDemo(demoRun.demo, demoRun.count, connection, url, args.openBrowser).catch(
          (error: unknown) => this.log(`Demo stopped: ${this.messageOf(error)}`),
        );
      } else if (botsRun) {
        this.startBots(botsRun.bots, botsRun.count, connection, url, args.openBrowser).catch(
          (error: unknown) => this.log(`Bots stopped: ${this.messageOf(error)}`),
        );
      } else {
        this.show(url, args.openBrowser);
      }
    } catch (error) {
      if (this.tunnel !== undefined) {
        await this.stopTunnel();
      }
      throw error;
    }
  }

  /** Synchronously kills every spawned process, the tunnel included, without waiting for it to leave; for handlers that may not await. */
  killNow(): void {
    this.processes.stop();
    if (this.tunnel !== undefined) {
      const handle = this.tunnel;
      this.tunnel = undefined;
      void Promise.resolve(handle.stop()).catch(() => undefined);
    }
  }

  /** Leaves the bot or demo table (waiting at most a second), then stops the tunnel and every spawned process. */
  async stop(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const patience = new Promise<void>((done) => {
      timer = setTimeout(done, LEAVE_TIMEOUT_MS);
    });
    try {
      await Promise.race([Promise.allSettled([this.table?.leave()]), patience]);
    } finally {
      clearTimeout(timer);
    }
    this.processes.stop();
    await this.stopTunnel();
  }

  private async stopTunnel(): Promise<void> {
    const handle = this.tunnel;
    this.tunnel = undefined;
    if (handle === undefined) return;
    try {
      await handle.stop();
    } catch {
      // The tunnel is dying anyway; the caller stops the rest regardless.
    }
  }

  private async startTunnel(online: true | string, gamePort: number): Promise<PublicUrlHandle> {
    this.log("Opening a public tunnel...");
    const name = online === true ? DEFAULT_PROVIDER : online;
    const provider = this.config.publicUrlProvider ?? resolvePublicUrlProvider(name);
    provider.onFailure = this.onTunnelFailure;
    const handle = await provider.start(gamePort);
    this.tunnel = handle;
    this.log(`Public URL: ${handle.url}`);
    return handle;
  }

  private show(url: string, openBrowser: boolean): void {
    if (openBrowser) {
      this.log(`Opening ${url}`);
      this.open(url);
    } else {
      this.log(`Open ${url}`);
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((done) => setTimeout(done, ms));
  }

  private require<T>(value: T | undefined, what: string): T {
    if (value === undefined) throw new Error(`${this.config.name} has no ${what}`);
    return value;
  }

  private messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  private async assertPortsFree(ports: Record<string, number>): Promise<void> {
    for (const [label, port] of Object.entries(ports)) {
      if (await this.probe.canConnect(port)) {
        throw new Error(`Port ${port} (${label}) is already in use`);
      }
    }
  }

  private async waitUntilReady(label: string, isReady: () => Promise<boolean>): Promise<void> {
    const deadline = Date.now() + this.readyTimeoutMs;
    while (!(await isReady())) {
      if (this.failure) throw new Error(this.failure);
      if (Date.now() > deadline) {
        throw new Error(`${label} did not answer within ${this.readyTimeoutMs / 1000}s`);
      }
      await this.sleep(POLL_MS);
    }
    this.log(`${label} is ready`);
  }

  private async startGameServer(
    mode: LaunchMode,
    gamePort: number,
    singleOrigin: boolean,
  ): Promise<void> {
    this.log("Starting game server...");
    const dist = join(this.config.gameDir, "dist");
    this.processes.start("game server", this.commands.server, this.config.gameDir, {
      PORT: String(gamePort),
      ...(singleOrigin ? { STATIC_DIR: dist } : { API_PORT: String(this.ports.api) }),
      // Host mode serves guests over the LAN; their browsers must reach and read the code API too.
      ...(mode === "host" ? { HOST: "0.0.0.0", ALLOWED_ORIGINS: "*" } : {}),
    });
    await this.waitUntilReady("Game server", () =>
      this.probe.isGameServer(gamePort, singleOrigin ? gamePort : this.ports.api),
    );
    if (singleOrigin) this.log(`Serving ${dist} on port ${gamePort}`);
  }

  private async startClientDev(): Promise<void> {
    this.log("Starting Vite dev server...");
    this.processes.start("Vite dev server", this.commands.dev, this.config.gameDir);
    await this.waitUntilReady("Vite", () =>
      this.probe.answers(`http://localhost:${this.ports.clientDev}/`),
    );
  }

  private connection(
    skill: number | undefined,
    gamePort: number,
    apiPort: number,
  ): BotConnection & { bot: BotOptions } {
    return {
      endpoint: `ws://localhost:${gamePort}`,
      apiPort,
      bot: {
        log: (line: string) => this.log(`Bots: ${line}`),
        ...(skill !== undefined ? { skill } : {}),
      },
    };
  }

  private async startBots(
    bots: LaunchBots<TState>,
    count: number,
    connection: BotConnection & { bot: BotOptions },
    clientUrl: string,
    browser: boolean,
  ): Promise<void> {
    const table = new BotTable({ ...bots.kit, ...connection });
    this.table = table;
    const code = await table.open();
    this.log(`Room ${code}: bots join once you have entered your name`);
    this.show(joinUrl(`${clientUrl}/`, code), browser);
    for (const bot of await table.seatBots({ count })) this.log(`${bot.name} joined ${code}`);
  }

  private async startDemo(
    demo: LaunchDemo<TState>,
    count: number,
    connection: BotConnection & { bot: BotOptions },
    clientUrl: string,
    browser: boolean,
  ): Promise<void> {
    const table: DemoTable<TState> = demo.create({ ...connection, bots: count });
    this.table = table;
    const code = await table.open();
    this.log(`Demo room ${code}: watch-only, ${count + 1} bots play one game`);
    this.show(tvUrl(`${clientUrl}/`, code), browser);
    await table.seatBots();
    await table.finished();
    this.log("Demo finished; Ctrl+C to exit");
  }
}
