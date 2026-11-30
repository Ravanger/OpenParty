import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { PublicUrlHandle, PublicUrlProvider } from "../PublicUrlProvider.js";
import { runTunnel } from "./runTunnel.js";

const URL_PATTERN = /https:\/\/[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.lhr\.life/;
const SSH_HINT =
  "localhost.run needs the ssh client (OpenSSH). Install it and put it on PATH, then re-run with --online=localhost-run.";

/** The executable name for the platform; Windows ships it as `ssh.exe`. */
const binaryNameFor = (platform: string): string => (platform === "win32" ? "ssh.exe" : "ssh");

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

/** The resolved options of the localhost.run provider. */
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
    return runTunnel({
      spawnFn: this.options.spawnFn,
      platform: this.options.platform,
      readyTimeoutMs: this.options.readyTimeoutMs,
      label: "ssh",
      command: [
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
      cwd: process.cwd(),
      urlPattern: URL_PATTERN,
      onEnded: (message) => this.onEnded?.(message),
    });
  }

  private resolveSsh(): void {
    const binaryName = binaryNameFor(this.options.platform);
    const pathEnv = this.options.pathEnv;
    for (const dir of pathEnv.split(delimiter)) {
      if (dir === "") continue;
      if (this.options.fs.existsSync(join(dir, binaryName))) return;
    }
    throw new Error(`ssh is not on PATH. ${SSH_HINT}`);
  }
}
