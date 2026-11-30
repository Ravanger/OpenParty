import type { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { exitReason } from "../kill.js";
import { ProcessGroup } from "../ProcessGroup.js";
import type { PublicUrlHandle } from "../PublicUrlProvider.js";

/** Everything one tunnel provider needs to run a supervised tunnel process. */
export interface TunnelRunOptions {
  /** The spawn seam; default `child_process.spawn`. */
  spawnFn: typeof spawn;
  /** The platform the process group is killed on. */
  platform: NodeJS.Platform;
  /** How long to wait for the tunnel to report its public URL. */
  readyTimeoutMs: number;
  /** The process-group label used in its internal failure/exit reports. */
  label: string;
  /** The full command array; the first element is the executable. */
  command: string[];
  /** Working directory for the tunnel process. */
  cwd: string;
  /** The text error messages use for the tunnel; defaults to `label`. */
  errorLabel?: string;
  /** Anchored URL pattern the tunnel's stdout is matched against. */
  urlPattern: RegExp;
  /** Called when the tunnel process dies after it started. */
  onEnded?: (message: string) => void;
}

/**
 * Runs one supervised tunnel process and resolves with its public URL, or rejects with a readable
 * error after stopping the process. The tunnel is non-fatal: exits are reported through
 * `onEnded` for the launcher to restart, never through the group's own failure callback.
 */
export function runTunnel(options: TunnelRunOptions): Promise<PublicUrlHandle> {
  return new Promise<PublicUrlHandle>((resolve, reject) => {
    const processes = new ProcessGroup(undefined, {
      spawnFn: options.spawnFn,
      platform: options.platform,
    });
    const child = processes.start(
      options.label,
      options.command,
      options.cwd,
      {},
      // The tunnel is supervised by the launcher, which restarts it: exits are not fatal.
      { stdio: "pipe", fatal: false, onExit: (message) => options.onEnded?.(message) },
    );
    let settled = false;
    const errorLabel = options.errorLabel ?? options.label;
    const timer = setTimeout(() => {
      finish(
        new Error(
          `${errorLabel} did not report a public URL within ${options.readyTimeoutMs / 1000}s`,
        ),
      );
    }, options.readyTimeoutMs);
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
      finish(new Error(`${errorLabel} started without a stdout stream to report its URL`));
      return;
    }
    const lines = createInterface({ input: stdout });
    lines.on("line", (line) => {
      const match = options.urlPattern.exec(line);
      if (match) {
        const url = match[0];
        finish(undefined, { url, stop: () => processes.stop() });
      }
    });
    child.on("exit", (code: number | null, signal: string | null) => {
      finish(
        new Error(
          `${errorLabel} exited before reporting a public URL (${exitReason(code, signal as NodeJS.Signals | null)})`,
        ),
      );
    });
    child.on("error", (error: Error) => {
      finish(new Error(`${errorLabel} could not start: ${error.message}`));
    });
  });
}
