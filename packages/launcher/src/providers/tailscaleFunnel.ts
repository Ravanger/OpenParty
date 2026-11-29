import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { exitReason } from "../kill.js";
import { ProcessGroup } from "../ProcessGroup.js";
import type { PublicUrlHandle, PublicUrlProvider } from "../PublicUrlProvider.js";

const URL_PATTERN = /https:\/\/[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;
const TAILSCALE_HINT =
  "Install Tailscale from https://tailscale.com/download, log in with `tailscale up` on this machine (a tailnet with the funnel attribute; the CLI updates the tailnet policy file), then re-run with --online=tailscale-funnel.";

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
    return this.startTunnel(localPort);
  }

  private resolveTailscale(): void {
    const pathEnv = this.options.pathEnv;
    for (const dir of pathEnv.split(delimiter)) {
      if (dir === "") continue;
      if (this.options.fs.existsSync(join(dir, "tailscale"))) return;
    }
    throw new Error(`tailscale is not on PATH. ${TAILSCALE_HINT}`);
  }

  /** Spawns the funnel through a private ProcessGroup and resolves once it reports its public URL. */
  private startTunnel(localPort: number): Promise<PublicUrlHandle> {
    return new Promise<PublicUrlHandle>((resolve, reject) => {
      const processes = new ProcessGroup(undefined, {
        spawnFn: this.options.spawnFn,
        platform: this.options.platform,
      });
      const child = processes.start(
        "tailscale",
        ["tailscale", "funnel", "--yes", "--https=443", `127.0.0.1:${localPort}`],
        process.cwd(),
        {},
        // The tunnel is supervised by the launcher, which restarts it: exits are not fatal.
        { stdio: "pipe", fatal: false, onExit: (message) => this.onEnded?.(message) },
      );
      let settled = false;
      const timer = setTimeout(() => {
        finish(
          new Error(
            `tailscale funnel did not report a public URL within ${this.options.readyTimeoutMs / 1000}s`,
          ),
        );
      }, this.options.readyTimeoutMs);
      const finish = (error?: unknown, result?: PublicUrlHandle): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error !== undefined) {
          processes.stop();
          reject(error);
          return;
        }
        resolve(result as PublicUrlHandle);
      };
      const stdout = child.stdout as Readable | null | undefined;
      if (stdout === null || stdout === undefined) {
        finish(new Error("tailscale funnel started without a stdout stream to report its URL"));
        return;
      }
      const lines = createInterface({ input: stdout });
      lines.on("line", (line) => {
        const match = URL_PATTERN.exec(line);
        if (match) {
          const url = match[0];
          finish(undefined, { url, stop: () => processes.stop() });
        }
      });
      child.on("exit", (code: number | null, signal: string | null) => {
        finish(
          new Error(
            `tailscale funnel exited before reporting a public URL (${exitReason(code, signal as NodeJS.Signals | null)})`,
          ),
        );
      });
      child.on("error", (error: Error) => {
        finish(new Error(`tailscale funnel could not start: ${error.message}`));
      });
    });
  }
}
