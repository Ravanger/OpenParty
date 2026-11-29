import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, promises as fsPromises } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { exitReason } from "../kill.js";
import { ProcessGroup } from "../ProcessGroup.js";
import type { PublicUrlHandle, PublicUrlProvider } from "../PublicUrlProvider.js";

/** The release metadata URL the provider resolves the matching asset from. */
const RELEASE_URL = "https://api.github.com/repos/cloudflare/cloudflared/releases/latest";
const MANUAL_HINT =
  "Install cloudflared from https://github.com/cloudflare/cloudflared/releases (no account needed, Apache-2.0) or add it to PATH, then re-run with --online.";
const TARBALL_SUFFIX = ".tgz";
const URL_PATTERN = /https:\/\/[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;

/** What the cloudflared provider needs from the filesystem, injectable for tests. */
export interface CloudflaredFs {
  existsSync(path: string): boolean;
  mkdir(path: string): Promise<void>;
  writeFile(path: string, data: Buffer): Promise<void>;
  unlink(path: string): Promise<void>;
  chmod(path: string, mode: number): Promise<void>;
}

const nodeFs: CloudflaredFs = {
  existsSync,
  mkdir: async (path) => {
    await fsPromises.mkdir(path, { recursive: true });
  },
  writeFile: (path, data) => fsPromises.writeFile(path, data),
  unlink: (path) => fsPromises.unlink(path),
  chmod: (path, mode) => fsPromises.chmod(path, mode),
};

/** The options of the cloudflared provider; every one of them injectable for tests. */
export interface CloudflaredProviderOptions {
  /** The platform the asset is picked for; default `process.platform`. */
  platform?: NodeJS.Platform;
  /** The CPU the asset is picked for; default `process.arch`. */
  arch?: string;
  /** The `fetch` implementation for the release metadata and the asset download; default the global `fetch`. */
  fetchFn?: typeof fetch;
  /** The filesystem seam; default the real filesystem. */
  fs?: CloudflaredFs;
  /** The cache directory the binary lands in; default `<home>/.cache/partygame/cloudflared`. */
  cacheDir?: string;
  /** The tunnel/tar spawn seam; default `child_process.spawn`. */
  spawnFn?: typeof spawn;
  /** The `PATH` to look for cloudflared in; default `process.env.PATH`. */
  pathEnv?: string;
  /** Whether stdin is an interactive terminal; default `process.stdin.isTTY`. */
  isInteractive?: () => boolean;
  /** The y/N confirmation; default reads one line from stdin. */
  confirmFn?: (question: string) => Promise<boolean>;
  /** How long to wait for the tunnel to report its URL; default 30000. */
  readyTimeoutMs?: number;
}

interface ResolvedCloudflaredProviderOptions {
  platform: NodeJS.Platform;
  arch: string;
  fetchFn: typeof fetch;
  fs: CloudflaredFs;
  cacheDir: string;
  spawnFn: typeof spawn;
  pathEnv: string;
  isInteractive: () => boolean;
  readyTimeoutMs: number;
  confirmFn: ((question: string) => Promise<boolean>) | undefined;
}

interface ReleaseAsset {
  name: string;
  browser_download_url: string;
  digest?: unknown;
}

interface ReleaseMetadata {
  tag_name: string;
  assets: ReleaseAsset[];
}

/** The release asset the platform/arch pair maps to; undefined when the release has none (e.g. Windows ARM). */
export const assetNameFor = (platform: string, arch: string): string | undefined => {
  const amd = arch === "x64" || arch === "amd64";
  if (platform === "darwin") {
    if (arch === "arm64") return "cloudflared-darwin-arm64.tgz";
    if (amd) return "cloudflared-darwin-amd64.tgz";
    return undefined;
  }
  if (platform === "linux") {
    if (amd) return "cloudflared-linux-amd64";
    if (arch === "arm64") return "cloudflared-linux-arm64";
    return undefined;
  }
  if (platform === "win32") {
    if (amd) return "cloudflared-windows-amd64.exe";
    return undefined;
  }
  return undefined;
};

/** The executable name for the platform. */
const binaryNameFor = (platform: string): string =>
  platform === "win32" ? "cloudflared.exe" : "cloudflared";

/** The executable bit only exists on POSIX platforms. */
const chmodable = (platform: string): boolean => platform !== "win32";

const defaultConfirm = async (question: string): Promise<boolean> => {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await new Promise<string>((done) => rl.question(question, done));
    return /^(y|yes)$/i.test(answer.trim());
  } finally {
    rl.close();
  }
};

/**
 * Public-URL provider: a free Cloudflare Quick Tunnel. Uses `cloudflared` from `PATH` when present; otherwise asks the host,
 * downloads the matching release asset, verifies the SHA-256 digest against the release metadata and caches it.
 * No account is needed and no secret is stored.
 */
export class CloudflaredProvider implements PublicUrlProvider {
  readonly name = "cloudflared";
  /** Called when the tunnel process dies after it started. */
  onEnded?: (message: string) => void;
  private readonly options: ResolvedCloudflaredProviderOptions;

  constructor(options: CloudflaredProviderOptions = {}) {
    this.options = {
      platform: options.platform ?? process.platform,
      arch: options.arch ?? process.arch,
      isInteractive: options.isInteractive ?? (() => process.stdin.isTTY === true),
      pathEnv: options.pathEnv ?? process.env.PATH ?? "",
      cacheDir: options.cacheDir ?? join(homedir(), ".cache", "partygame", "cloudflared"),
      readyTimeoutMs: options.readyTimeoutMs ?? 30_000,
      fetchFn: options.fetchFn ?? globalThis.fetch,
      spawnFn: options.spawnFn ?? spawn,
      fs: options.fs ?? nodeFs,
      confirmFn: options.confirmFn,
    };
  }

  /** Starts the tunnel for `localPort`; rejects with a readable error and stops the tunnel before rejecting. */
  async start(localPort: number): Promise<PublicUrlHandle> {
    const binary = await this.resolveBinary();
    return this.startTunnel(binary, localPort);
  }

  private async resolveBinary(): Promise<string> {
    const platform = this.options.platform;
    const arch = this.options.arch;
    const binaryName = binaryNameFor(platform);
    const pathEnv = this.options.pathEnv;
    for (const dir of pathEnv.split(delimiter)) {
      if (dir === "") continue;
      const candidate = join(dir, binaryName);
      if (this.options.fs.existsSync(candidate)) return candidate;
    }
    if (!this.options.isInteractive()) throw new Error(MANUAL_HINT);
    const confirmFn = this.options.confirmFn ?? defaultConfirm;
    const wants = await confirmFn(
      `cloudflared is not on PATH. Download it into ${this.options.cacheDir}? [y/N] `,
    );
    if (!wants) throw new Error(MANUAL_HINT);
    return this.download(platform, arch, binaryName);
  }

  private async download(
    platform: NodeJS.Platform,
    arch: string,
    binaryName: string,
  ): Promise<string> {
    const assetName = assetNameFor(platform, arch);
    if (assetName === undefined) {
      throw new Error(`cloudflared ships no release asset for ${platform}/${arch}. ${MANUAL_HINT}`);
    }
    const release = await this.fetchRelease();
    const asset = release.assets.find((candidate) => candidate.name === assetName);
    if (asset === undefined) {
      throw new Error(
        `cloudflared release metadata has no asset named "${assetName}". ${MANUAL_HINT}`,
      );
    }
    const digest = digestOf(asset);
    if (digest === null) {
      throw new Error(
        `cloudflared release metadata gives no SHA-256 digest for "${asset.name}"; refusing to run an unverified file. ${MANUAL_HINT}`,
      );
    }
    const bytes = Buffer.from(
      await (await this.options.fetchFn(asset.browser_download_url)).arrayBuffer(),
    );
    const actual = createHash("sha256").update(bytes).digest("hex");
    const version = release.tag_name || "latest";
    const targetDir = join(this.options.cacheDir, version);
    if (assetName.endsWith(TARBALL_SUFFIX)) {
      return this.installTarballAsset({
        assetName,
        targetDir,
        bytes,
        digest,
        actual,
        binaryName,
        platform,
      });
    }
    const target = join(targetDir, binaryName);
    await this.options.fs.mkdir(targetDir);
    await this.options.fs.writeFile(target, bytes);
    if (actual !== digest) {
      await this.options.fs.unlink(target).catch(() => undefined);
      throw new Error(mismatchMessage(assetName, digest, actual));
    }
    if (chmodable(platform)) await this.options.fs.chmod(target, 0o755);
    return target;
  }

  private async installTarballAsset(options: {
    assetName: string;
    targetDir: string;
    bytes: Buffer;
    digest: string;
    actual: string;
    binaryName: string;
    platform: NodeJS.Platform;
  }): Promise<string> {
    await this.options.fs.mkdir(options.targetDir);
    const tmpArchive = join(options.targetDir, ".cloudflared-archive.tgz");
    await this.options.fs.writeFile(tmpArchive, options.bytes);
    try {
      if (options.actual !== options.digest) {
        throw new Error(mismatchMessage(options.assetName, options.digest, options.actual));
      }
      await this.extractOnlyEntry(tmpArchive, options.targetDir);
    } finally {
      await this.options.fs.unlink(tmpArchive).catch(() => undefined);
    }
    const target = join(options.targetDir, options.binaryName);
    await this.options.fs.chmod(target, 0o755);
    return target;
  }

  /** Extracts only the `cloudflared` entry of the tarball with the system tar; nothing else is marked executable. */
  private extractOnlyEntry(archive: string, targetDir: string): Promise<void> {
    return new Promise((done, reject) => {
      const child = this.options.spawnFn("tar", ["-xzf", archive, "-C", targetDir, "cloudflared"], {
        stdio: "ignore",
        detached: false,
      });
      child.on("error", (error: Error) =>
        reject(new Error(`Could not extract cloudflared: ${error.message}`)),
      );
      child.on("exit", (code: number | null) => {
        if (code === 0) done();
        else reject(new Error(`Extracting cloudflared failed (code ${code ?? "none"})`));
      });
    });
  }

  private async fetchRelease(): Promise<ReleaseMetadata> {
    const response = await this.options.fetchFn(RELEASE_URL, {
      headers: { accept: "application/vnd.github+json", "user-agent": "openparty-launcher" },
    });
    if (!response.ok) {
      throw new Error(
        `Could not fetch the cloudflared release metadata (HTTP ${response.status}). ${MANUAL_HINT}`,
      );
    }
    const metadata = (await response.json()) as Partial<ReleaseMetadata>;
    if (typeof metadata.tag_name !== "string" || !Array.isArray(metadata.assets)) {
      throw new Error(`Unexpected cloudflared release metadata. ${MANUAL_HINT}`);
    }
    return metadata as ReleaseMetadata;
  }

  /** Spawns the tunnel through a private ProcessGroup and resolves once it reports its public URL. */
  private startTunnel(binary: string, localPort: number): Promise<PublicUrlHandle> {
    return new Promise<PublicUrlHandle>((resolve, reject) => {
      const processes = new ProcessGroup(undefined, {
        spawnFn: this.options.spawnFn,
        platform: this.options.platform,
      });
      const child = processes.start(
        "cloudflared",
        [binary, "tunnel", "--url", `http://localhost:${localPort}`],
        this.options.cacheDir,
        {},
        // The tunnel is supervised by the launcher, which restarts it: exits are not fatal.
        { stdio: "pipe", fatal: false, onExit: (message) => this.onEnded?.(message) },
      );
      let settled = false;
      const timer = setTimeout(() => {
        finish(
          new Error(
            `cloudflared did not report a public URL within ${this.options.readyTimeoutMs / 1000}s`,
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
        finish(new Error("cloudflared started without a stdout stream to report its URL"));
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
            `cloudflared exited before reporting a public URL (${exitReason(code, signal as NodeJS.Signals | null)})`,
          ),
        );
      });
      child.on("error", (error: Error) => {
        finish(new Error(`cloudflared could not start: ${error.message}`));
      });
    });
  }
}

function mismatchMessage(assetName: string, expected: string, actual: string): string {
  return `SHA-256 mismatch for ${assetName}: expected ${expected}, got ${actual}. The file was deleted and was not run.`;
}

function digestOf(asset: ReleaseAsset): string | null {
  if (typeof asset.digest !== "string") return null;
  const match = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest);
  return match?.[1] !== undefined ? match[1].toLowerCase() : null;
}
