import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { PublicUrlHandle, PublicUrlProvider } from "../PublicUrlProvider.js";
import { runTunnel } from "./runTunnel.js";

const URL_PATTERN = /https:\/\/[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.ts\.net/;
const TAILSCALE_HINT =
  "Install Tailscale from https://tailscale.com/download, log in with `tailscale up` on this machine (a tailnet with the funnel attribute; the CLI updates the tailnet policy file), then re-run with --online=tailscale-funnel.";

/** The executable name for the platform; Windows ships it as `tailscale.exe`. */
const binaryNameFor = (platform: string): string =>
  platform === "win32" ? "tailscale.exe" : "tailscale";

/** What the Tailscale Funnel provider needs from the filesystem, injectable for tests. */
export interface TailscaleFunnelFs {
  existsSync(path: string): boolean;
}

/** The options of the Tailscale Funnel provider; every one of them injectable for tests. */
export interface TailscaleFunnelProviderOptions {
  /** The `PATH` to look for tailscale in; default `process.env.PATH`. */
  pathEnv?: string;
  /** The filesystem seam; default the real filesystem. */
  fs?: TailscaleFunnelFs;
  /** The spawn seam; default `child_process.spawn`. */
  spawnFn?: typeof spawn;
  /** The platform the process group is killed on; default `process.platform`. */
  platform?: NodeJS.Platform;
  /** How long to wait for the funnel to report its URL; default 30000. */
  readyTimeoutMs?: number;
}

/** The resolved options of the Tailscale Funnel provider. */
interface ResolvedTailscaleFunnelOptions {
  pathEnv: string;
  fs: TailscaleFunnelFs;
  spawnFn: typeof spawn;
  platform: NodeJS.Platform;
  readyTimeoutMs: number;
}

const nodeFs: TailscaleFunnelFs = { existsSync };

/**
 * Public-URL provider: a Tailscale Funnel. The machine must already be logged into a tailnet with
 * the funnel node attribute — the CLI is the only requirement and no token is stored. The stable
 * `*.ts.net` URL the funnel prints is the public link guests open.
 */
export class TailscaleFunnelProvider implements PublicUrlProvider {
  readonly name = "tailscale-funnel";
  /** Called when the funnel process dies after it started. */
  onEnded?: (message: string) => void;
  private readonly options: ResolvedTailscaleFunnelOptions;

  constructor(options: TailscaleFunnelProviderOptions = {}) {
    this.options = {
      pathEnv: options.pathEnv ?? process.env.PATH ?? "",
      fs: options.fs ?? nodeFs,
      spawnFn: options.spawnFn ?? spawn,
      platform: options.platform ?? process.platform,
      readyTimeoutMs: options.readyTimeoutMs ?? 30_000,
    };
  }

  /** Starts the funnel for `localPort`; rejects with a readable error and stops the funnel before rejecting. */
  async start(localPort: number): Promise<PublicUrlHandle> {
    this.resolveTailscale();
    return runTunnel({
      spawnFn: this.options.spawnFn,
      platform: this.options.platform,
      readyTimeoutMs: this.options.readyTimeoutMs,
      label: "tailscale",
      errorLabel: "tailscale funnel",
      command: ["tailscale", "funnel", "--yes", "--https=443", `127.0.0.1:${localPort}`],
      cwd: process.cwd(),
      urlPattern: URL_PATTERN,
      onEnded: (message) => this.onEnded?.(message),
    });
  }

  private resolveTailscale(): void {
    const binaryName = binaryNameFor(this.options.platform);
    const pathEnv = this.options.pathEnv;
    for (const dir of pathEnv.split(delimiter)) {
      if (dir === "") continue;
      if (this.options.fs.existsSync(join(dir, binaryName))) return;
    }
    throw new Error(`tailscale is not on PATH. ${TAILSCALE_HINT}`);
  }
}
