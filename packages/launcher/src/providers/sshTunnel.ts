import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { exitReason } from "../kill.js";
import { ProcessGroup } from "../ProcessGroup.js";
import type { PublicUrlHandle, PublicUrlProvider } from "../PublicUrlProvider.js";

const URL_PATTERN = /https:\/\/[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;
const SSH_HINT =
  "localhost.run needs the ssh client (OpenSSH). Install it and put it on PATH, then re-run with --online=localhost-run.";

/** What the localhost.run provider needs from the filesystem, injectable for tests. */
export interface SshTunnelFs {
  existsSync(path: string): boolean;
}

/** The options of the localhost.run provider; every one of them injectable for tests. */
export interface LocalhostRunProviderOptions {
  /** The `PATH` to look for ssh in; default `process.env.PATH`. */
  pathEnv?: string;
  /** The filesystem seam; default the real filesystem. */
  fs?: SshTunnelFs;
  /** The spawn seam; default `child_process.spawn`. */
  spawnFn?: typeof spawn;
  /** The platform the process group is killed on; default `process.platform`. */
  platform?: NodeJS.Platform;
  /** How long to wait for the tunnel to report its URL; default 30000. */
  readyTimeoutMs?: number;
}

/** The platform the tunnel runs on. */
interface ResolvedLocalhostRunOptions {
  pathEnv: string;
  fs: SshTunnelFs;
  spawnFn: typeof spawn;
  platform: NodeJS.Platform;
  readyTimeoutMs: number;
}

const nodeFs: SshTunnelFs = { existsSync };

/**
 * Public-URL provider: a free localhost.run SSH tunnel. No account and no token — the ssh client is
 * the only requirement, so the public URL rides a plain `ssh -R` with no secrets involved. The
 * tunnel process is supervised like every other provider: exits are reported through `onEnded`.
 */
export class LocalhostRunProvider implements PublicUrlProvider {
  readonly name = "localhost-run";
  /** Called when the tunnel process dies after it started. */
  onEnded?: (message: string) => void;
  private readonly options: ResolvedLocalhostRunOptions;

  constructor(options: LocalhostRunProviderOptions = {}) {
    this.options = {
      pathEnv: options.pathEnv ?? process.env.PATH ?? "",
      fs: options.fs ?? nodeFs,
      spawnFn: options.spawnFn ?? spawn,
      platform: options.platform ?? process.platform,
      readyTimeoutMs: options.readyTimeoutMs ?? 30_000,
    };
  }

  /** Starts the tunnel for `localPort`; rejects with a readable error and stops the tunnel before rejecting. */
  async start(localPort: number): Promise<PublicUrlHandle> {
    this.resolveSsh();
    return this.startTunnel(localPort);
  }

  private resolveSsh(): void {
    const pathEnv = this.options.pathEnv;
    for (const dir of pathEnv.split(delimiter)) {
      if (dir === "") continue;
      if (this.options.fs.existsSync(join(dir, "ssh"))) return;
    }
    throw new Error(`ssh is not on PATH. ${SSH_HINT}`);
  }

  /** Spawns the ssh tunnel through a private ProcessGroup and resolves once it reports its public URL. */
  private startTunnel(localPort: number): Promise<PublicUrlHandle> {
    return new Promise<PublicUrlHandle>((resolve, reject) => {
      const processes = new ProcessGroup(undefined, {
        spawnFn: this.options.spawnFn,
        platform: this.options.platform,
      });
      const child = processes.start(
        "ssh",
        [
          "ssh",
          "-o",
          "StrictHostKeyChecking=accept-new",
          "-o",
          "ConnectTimeout=30",
          "-o",
          "ServerAliveInterval=60",
          "-R",
          `80:127.0.0.1:${localPort}`,
          "nokey@localhost.run",
        ],
        process.cwd(),
        {},
        // The tunnel is supervised by the launcher, which restarts it: exits are not fatal.
        { stdio: "pipe", fatal: false, onExit: (message) => this.onEnded?.(message) },
      );
      let settled = false;
      const timer = setTimeout(() => {
        finish(
          new Error(
            `ssh did not report a public URL within ${this.options.readyTimeoutMs / 1000}s`,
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
        finish(new Error("ssh started without a stdout stream to report its URL"));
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
            `ssh exited before reporting a public URL (${exitReason(code, signal as NodeJS.Signals | null)})`,
          ),
        );
      });
      child.on("error", (error: Error) => {
        finish(new Error(`ssh could not start: ${error.message}`));
      });
    });
  }
}
