import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  assetNameFor,
  type CloudflaredFs,
  CloudflaredProvider,
} from "../../src/providers/cloudflared.js";

interface FakeChild {
  pid: number;
  exitCode: number | null;
  stdout: Readable;
  kill: ReturnType<typeof vi.fn>;
  on(event: string, listener: (...args: unknown[]) => void): FakeChild;
  emit(event: string, ...args: unknown[]): void;
}

const fakeChild = (): FakeChild => {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const stdout = new Readable({ read() {} });
  const child: FakeChild = {
    pid: 4242,
    exitCode: null,
    stdout,
    kill: vi.fn(() => true),
    on(event, listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return child;
    },
    emit(event, ...args) {
      for (const listener of listeners.get(event) ?? []) listener(...args);
    },
  };
  return child;
};

const tunnelFake = () => {
  const child = fakeChild();
  const spawned: { called: boolean } = { called: false };
  const spawnFn = vi.fn(() => {
    spawned.called = true;
    return child as never;
  });
  return { child, spawned, spawnFn };
};

const fakeFs = (existing: (path: string) => boolean = () => false) => {
  const writes: Array<{ path: string; data: Buffer }> = [];
  const unlinks: string[] = [];
  const chmods: Array<{ path: string; mode: number }> = [];
  const mkdirs: string[] = [];
  const fs: CloudflaredFs = {
    existsSync: (path) => existing(path),
    mkdir: async (path) => {
      mkdirs.push(path);
    },
    writeFile: async (path, data) => {
      writes.push({ path, data });
    },
    unlink: async (path) => {
      unlinks.push(path);
    },
    chmod: async (path, mode) => {
      chmods.push({ path, mode });
    },
  };
  return { fs, writes, unlinks, chmods, mkdirs };
};

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

const assetsIn = (assets: Array<{ name: string; url?: string; digest?: string | null }>) =>
  assets.map((asset) => ({
    name: asset.name,
    browser_download_url: asset.url ?? `https://example.test/${asset.name}`,
    ...(asset.digest === null ? {} : { digest: asset.digest }),
  }));

const releaseMeta = (
  tagName: string,
  assets: Array<{ name: string; url?: string; digest?: string | null }>,
) => ({
  tag_name: tagName,
  assets: assetsIn(assets),
});

const fetchReturning =
  (bodies: Record<string, unknown>, bytesByUrl: Record<string, Buffer>) =>
  async (url: string | URL | Request): Promise<Response> => {
    const key = String(url);
    if (key.includes("releases/latest")) {
      const body = bodies.meta;
      if (body === undefined) return new Response("nope", { status: 500 });
      return new Response(JSON.stringify(body), { status: 200 });
    }
    const bytes = bytesByUrl[key];
    if (bytes === undefined) return new Response("missing", { status: 404 });
    return new Response(new Uint8Array(bytes), { status: 200 });
  };

const defaultOptions = (overrides: Record<string, unknown> = {}) => ({
  fs: fakeFs().fs,
  cacheDir: "/cache/partygame/cloudflared",
  platform: "linux" as NodeJS.Platform,
  arch: "x64",
  isInteractive: () => true,
  pathEnv: "",
  confirmFn: async () => true,
  ...overrides,
});

describe("assetNameFor", () => {
  it.each([
    ["darwin", "arm64", "cloudflared-darwin-arm64.tgz"],
    ["darwin", "x64", "cloudflared-darwin-amd64.tgz"],
    ["darwin", "amd64", "cloudflared-darwin-amd64.tgz"],
    ["linux", "x64", "cloudflared-linux-amd64"],
    ["linux", "amd64", "cloudflared-linux-amd64"],
    ["linux", "arm64", "cloudflared-linux-arm64"],
    ["win32", "x64", "cloudflared-windows-amd64.exe"],
    ["win32", "amd64", "cloudflared-windows-amd64.exe"],
  ])("maps %s/%s to %s", (platform, arch, asset) => {
    expect(assetNameFor(platform, arch)).toBe(asset);
  });

  it.each([
    ["win32", "arm64"],
    ["darwin", "ia32"],
    ["linux", "ia32"],
    ["linux", "386"],
    ["freebsd", "x64"],
  ])("returns undefined for the unsupported pair %s/%s", (platform, arch) => {
    expect(assetNameFor(platform, arch)).toBeUndefined();
  });
});

describe("CloudflaredProvider PATH resolution", () => {
  it("uses cloudflared from PATH without asking or downloading", async () => {
    const tunnelChild = fakeChild();
    const spawnFn = vi.fn(() => tunnelChild as never);
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      pathEnv: "/bin:/usr/local/bin",
      fs: fakeFs((path) => path === "/usr/local/bin/cloudflared").fs,
      spawnFn: spawnFn as never,
      fetchFn: vi.fn() as never,
    });
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalled());
    tunnelChild.stdout.push("2026-11-28T10:00:00Z INF | https://path-binary.trycloudflare.com |\n");
    const handle = await handlePromise;
    expect(handle.url).toBe("https://path-binary.trycloudflare.com");
  });

  it("refuses with the manual-install hint when the run is not interactive", async () => {
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      isInteractive: () => false,
      confirmFn: vi.fn(async () => true),
    });
    await expect(provider.start(3000)).rejects.toThrow(/github\.com\/cloudflare\/cloudflared/);
    expect(provider).toBeDefined();
  });

  it("refuses with the manual-install hint when the host declines the download", async () => {
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      confirmFn: vi.fn(async () => false),
      fetchFn: vi.fn() as never,
    });
    await expect(provider.start(3000)).rejects.toThrow(/github\.com\/cloudflare\/cloudflared/);
  });
});

describe("CloudflaredProvider download", () => {
  it("downloads, verifies and marks a raw binary executable", async () => {
    const bytes = Buffer.from("fake-linux-binary");
    const digest = sha256(bytes);
    const meta = releaseMeta("2026.11.2", [
      { name: "cloudflared-linux-amd64", digest: `sha256:${digest}` },
    ]);
    const body = new Map([["meta", meta]]);
    const bytesByUrl = new Map([[`https://example.test/cloudflared-linux-amd64`, bytes]]);
    const fetchFn = vi.fn(fetchReturning(Object.fromEntries(body), Object.fromEntries(bytesByUrl)));
    const fake = fakeFs();
    const tunnelChild = fakeChild();
    const spawnCalls: string[][] = [];
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      fetchFn: fetchFn as never,
      fs: fake.fs,
      spawnFn: vi.fn((_file: string, args: string[]) => {
        spawnCalls.push(args);
        return tunnelChild as never;
      }) as never,
    });
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => expect(spawnCalls.length).toBe(1));
    tunnelChild.stdout.push("https://path-binary.trycloudflare.com\n");
    const handle = await handlePromise;
    expect(handle.url).toContain("https://");
    expect(fetchFn).toHaveBeenCalledWith(
      "https://api.github.com/repos/cloudflare/cloudflared/releases/latest",
      expect.anything(),
    );
    expect(fetchFn).toHaveBeenCalledWith("https://example.test/cloudflared-linux-amd64");
    expect(fake.writes).toEqual([
      { path: "/cache/partygame/cloudflared/2026.11.2/cloudflared", data: bytes },
    ]);
    expect(fake.chmods).toEqual([
      { path: "/cache/partygame/cloudflared/2026.11.2/cloudflared", mode: 0o755 },
    ]);
    expect(fake.unlinks).toEqual([]);
    expect(spawnCalls.some((args) => args.includes("tar"))).toBe(false);
  });

  it("refuses with a readable error when the asset download fails", async () => {
    const bytes = Buffer.from("fake-linux-binary");
    const meta = releaseMeta("2026.11.2", [
      { name: "cloudflared-linux-amd64", digest: `sha256:${sha256(bytes)}` },
    ]);
    const fetchFn = vi.fn(fetchReturning({ meta }, {}));
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      fetchFn: fetchFn as never,
      spawnFn: vi.fn(() => fakeChild() as never) as never,
    });
    await expect(provider.start(3000)).rejects.toThrow(
      /Could not download the cloudflared asset \(HTTP 404\)/,
    );
  });

  it("aborts a digest mismatch, deletes the file and never runs it", async () => {
    const bytes = Buffer.from("fake-linux-binary");
    const meta = releaseMeta("2026.11.2", [
      { name: "cloudflared-linux-amd64", digest: `sha256:${"0".repeat(64)}` },
    ]);
    const fetchFn = vi.fn(
      fetchReturning({ meta }, { "https://example.test/cloudflared-linux-amd64": bytes }),
    );
    const fake = fakeFs();
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      fetchFn: fetchFn as never,
      fs: fake.fs,
      spawnFn: vi.fn(() => fakeChild() as never) as never,
    });
    await expect(provider.start(3000)).rejects.toThrow(/SHA-256 mismatch/);
    expect(fake.unlinks).toEqual(["/cache/partygame/cloudflared/2026.11.2/cloudflared"]);
    expect(fake.chmods).toEqual([]);
  });

  it("refuses when the release metadata has no asset for the pair", async () => {
    const meta = releaseMeta("2026.11.2", [
      { name: "cloudflared-linux-386", digest: `sha256:${"0".repeat(64)}` },
    ]);
    const fetchFn = vi.fn(fetchReturning({ meta }, {}));
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      fetchFn: fetchFn as never,
      spawnFn: vi.fn(() => fakeChild() as never) as never,
    });
    await expect(provider.start(3000)).rejects.toThrow(/no asset named "cloudflared-linux-amd64"/);
  });

  it("refuses when the asset carries no digest", async () => {
    const meta = releaseMeta("2026.11.2", [{ name: "cloudflared-linux-amd64", digest: null }]);
    const fetchFn = vi.fn(
      fetchReturning(
        { meta },
        { "https://example.test/cloudflared-linux-amd64": Buffer.from("x") },
      ),
    );
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      fetchFn: fetchFn as never,
      spawnFn: vi.fn(() => fakeChild() as never) as never,
    });
    await expect(provider.start(3000)).rejects.toThrow(/no SHA-256 digest/);
  });

  it("refuses when the platform/arch pair has no asset", async () => {
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      platform: "win32",
      arch: "arm64",
      fetchFn: vi.fn() as never,
    });
    await expect(provider.start(3000)).rejects.toThrow(/ships no release asset for win32\/arm64/);
  });

  it("refuses when the release metadata cannot be fetched", async () => {
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      fs: fakeFs().fs,
      fetchFn: fetchReturning({}, {}) as never,
      spawnFn: vi.fn(() => fakeChild() as never) as never,
    });
    await expect(provider.start(3000)).rejects.toThrow(
      /Could not fetch the cloudflared release metadata/,
    );
  });

  it("refuses when the release metadata is malformed", async () => {
    const fetchFn = vi.fn(
      async (_url: string | URL | Request) =>
        new Response(JSON.stringify({ unexpected: true }), { status: 200 }),
    );
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      fs: fakeFs().fs,
      fetchFn: fetchFn as never,
      spawnFn: vi.fn(() => fakeChild() as never) as never,
    });
    await expect(provider.start(3000)).rejects.toThrow(/Unexpected cloudflared release metadata/);
  });

  it("verifies a macOS tarball, extracts only the cloudflared entry and marks it executable", async () => {
    const bytes = Buffer.from("fake-tgz");
    const digest = sha256(bytes);
    const meta = releaseMeta("2026.11.2", [
      { name: "cloudflared-darwin-arm64.tgz", digest: `sha256:${digest}` },
    ]);
    const tarChild = fakeChild();
    const tunnelChild = fakeChild();
    let tarSpawned = false;
    const spawnFn = vi.fn((file: string, args: string[]) => {
      if (file === "tar") {
        tarSpawned = true;
        expect(args).toContain("-C");
        expect(args[args.indexOf("-C") + 1]).toBe("/cache/partygame/cloudflared/2026.11.2");
        expect(args[args.length - 1]).toBe("cloudflared");
        return tarChild as never;
      }
      expect(file).toBe("/cache/partygame/cloudflared/2026.11.2/cloudflared");
      return tunnelChild as never;
    });
    const fetchFn = vi.fn(
      fetchReturning({ meta }, { "https://example.test/cloudflared-darwin-arm64.tgz": bytes }),
    );
    const fake = fakeFs();
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      platform: "darwin",
      arch: "arm64",
      fetchFn: fetchFn as never,
      fs: fake.fs,
      spawnFn: spawnFn as never,
    });
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => {
      expect(tarSpawned).toBe(true);
    });
    tarChild.emit("exit", 0);
    tunnelChild.stdout.push("2026-11-28T10:00:00Z INF | https://tarball-url.trycloudflare.com |\n");
    const handle = await handlePromise;
    expect(handle.url).toBe("https://tarball-url.trycloudflare.com");
    expect(fake.chmods).toEqual([
      { path: "/cache/partygame/cloudflared/2026.11.2/cloudflared", mode: 0o755 },
    ]);
    expect(fake.unlinks).toEqual([
      "/cache/partygame/cloudflared/2026.11.2/.cloudflared-archive.tgz",
    ]);
  });

  it("aborts a macOS tarball digest mismatch and deletes the archive", async () => {
    const bytes = Buffer.from("fake-tgz");
    const meta = releaseMeta("2026.11.2", [
      { name: "cloudflared-darwin-arm64.tgz", digest: `sha256:${"0".repeat(64)}` },
    ]);
    const fetchFn = vi.fn(
      fetchReturning({ meta }, { "https://example.test/cloudflared-darwin-arm64.tgz": bytes }),
    );
    const fake = fakeFs();
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      platform: "darwin",
      arch: "arm64",
      fetchFn: fetchFn as never,
      fs: fake.fs,
      spawnFn: vi.fn(() => fakeChild() as never) as never,
    });
    await expect(provider.start(3000)).rejects.toThrow(/SHA-256 mismatch/);
    expect(fake.unlinks).toEqual([
      "/cache/partygame/cloudflared/2026.11.2/.cloudflared-archive.tgz",
    ]);
    expect(fake.chmods).toEqual([]);
  });

  it("uses the exe name and skips chmod on Windows", async () => {
    const bytes = Buffer.from("fake-windows-binary");
    const meta = releaseMeta("2026.11.2", [
      { name: "cloudflared-windows-amd64.exe", digest: `sha256:${sha256(bytes)}` },
    ]);
    const fetchFn = vi.fn(
      fetchReturning({ meta }, { "https://example.test/cloudflared-windows-amd64.exe": bytes }),
    );
    const fake = fakeFs();
    const tunnel = tunnelFake();
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      platform: "win32",
      arch: "x64",
      fetchFn: fetchFn as never,
      fs: fake.fs,
      spawnFn: tunnel.spawnFn as never,
    });
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => expect(tunnel.spawned.called).toBe(true));
    tunnel.child.stdout.push("https://path-binary.trycloudflare.com\n");
    const handle = await handlePromise;
    expect(handle.url).toContain("https://");
    expect(fake.writes).toEqual([
      { path: "/cache/partygame/cloudflared/2026.11.2/cloudflared.exe", data: bytes },
    ]);
    expect(fake.chmods).toEqual([]);
  });
});

describe("CloudflaredProvider URL parsing", () => {
  it("ignores a docs URL printed before the tunnel URL", async () => {
    const tunnelChild = fakeChild();
    const spawnFn = vi.fn(() => tunnelChild as never);
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      pathEnv: "/bin",
      fs: fakeFs((path) => path === "/bin/cloudflared").fs,
      spawnFn: spawnFn as never,
    });
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalled());
    tunnelChild.stdout.push(
      "docs https://example.com/docs\n2026-11-28T10:00:00Z INF | https://real-tunnel.trycloudflare.com |\n",
    );
    const handle = await handlePromise;
    expect(handle.url).toBe("https://real-tunnel.trycloudflare.com");
  });
});

describe("CloudflaredProvider tunnel", () => {
  const urls = ["https://somename.trycloudflare.com"];

  it("parses the public URL from the tunnel output and stops it on demand", async () => {
    const tunnelChild = fakeChild();
    const spawnFn = vi.fn(() => tunnelChild as never);
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      pathEnv: "/bin",
      fs: fakeFs((path) => path === "/bin/cloudflared").fs,
      spawnFn: spawnFn as never,
    });
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => {
      expect(spawnFn).toHaveBeenCalled();
    });
    tunnelChild.stdout.push(
      `2026-11-28T10:00:00Z INF +--\n2026-11-28T10:00:00Z INF |  https://somename.trycloudflare.com  |\n`,
    );
    const handle = await handlePromise;
    expect(handle.url).toBe(urls[0]);
    handle.stop();
    expect(tunnelChild.kill).toHaveBeenCalled();
  });

  it("rejects when the tunnel exits before reporting its URL and leaves nothing running", async () => {
    const tunnelChild = fakeChild();
    const spawnFn = vi.fn(() => tunnelChild as never);
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      pathEnv: "/bin",
      fs: fakeFs((path) => path === "/bin/cloudflared").fs,
      spawnFn: spawnFn as never,
    });
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => {
      expect(spawnFn).toHaveBeenCalled();
    });
    tunnelChild.emit("exit", 2, null);
    await expect(handlePromise).rejects.toThrow(/exited before reporting a public URL/);
  });

  it("rejects when the tunnel never reports a URL within the budget", async () => {
    const tunnelChild = fakeChild();
    const spawnFn = vi.fn(() => tunnelChild as never);
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      pathEnv: "/bin",
      fs: fakeFs((path) => path === "/bin/cloudflared").fs,
      spawnFn: spawnFn as never,
      readyTimeoutMs: 50,
    });
    await expect(provider.start(3000)).rejects.toThrow(/did not report a public URL/);
    expect(tunnelChild.kill).toHaveBeenCalled();
  });

  it("rejects when the tunnel child cannot start", async () => {
    const tunnelChild = fakeChild();
    const spawnFn = vi.fn(() => tunnelChild as never);
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      pathEnv: "/bin",
      fs: fakeFs((path) => path === "/bin/cloudflared").fs,
      spawnFn: spawnFn as never,
    });
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => {
      expect(spawnFn).toHaveBeenCalled();
    });
    tunnelChild.emit("error", new Error("spawn failed"));
    await expect(handlePromise).rejects.toThrow(/cloudflared could not start: spawn failed/);
  });
});

describe("CloudflaredProvider onEnded", () => {
  it("reports a tunnel that dies after it started", async () => {
    const onEnded = vi.fn();
    const tunnelChild = fakeChild();
    const spawnFn = vi.fn(() => tunnelChild as never);
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      pathEnv: "/bin",
      fs: fakeFs((path) => path === "/bin/cloudflared").fs,
      spawnFn: spawnFn as never,
    });
    provider.onEnded = onEnded;
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => {
      expect(spawnFn).toHaveBeenCalled();
    });
    tunnelChild.stdout.push("https://dies-later.trycloudflare.com\n");
    const handle = await handlePromise;
    expect(handle.url).toBe("https://dies-later.trycloudflare.com");
    tunnelChild.exitCode = 1;
    tunnelChild.emit("exit", 1, null);
    await vi.waitFor(() => {
      expect(onEnded).toHaveBeenCalled();
    });
    expect(onEnded.mock.calls[0]?.[0]).toMatch(/cloudflared exited unexpectedly/);
  });
});

describe("CloudflaredProvider default filesystem", () => {
  it("writes and chmods the binary through the real filesystem", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cloudflared-realfs-"));
    try {
      const bytes = Buffer.from("fake-linux-binary");
      const meta = releaseMeta("2026.11.2", [
        { name: "cloudflared-linux-amd64", digest: `sha256:${sha256(bytes)}` },
      ]);
      const fetchFn = vi.fn(
        fetchReturning({ meta }, { "https://example.test/cloudflared-linux-amd64": bytes }),
      );
      const tunnel: { child?: ReturnType<typeof fakeChild>; spawned: { called: boolean } } = {
        spawned: { called: false },
      };
      const spawnFn = vi.fn(() => {
        tunnel.spawned.called = true;
        tunnel.child = fakeChild();
        return tunnel.child as never;
      });
      const provider = new CloudflaredProvider({
        cacheDir: dir,
        platform: "linux",
        arch: "x64",
        fetchFn: fetchFn as never,
        spawnFn: spawnFn as never,
        pathEnv: "",
        isInteractive: () => true,
        confirmFn: vi.fn(async () => true),
      });
      const handlePromise = provider.start(3000);
      await vi.waitFor(() => expect(tunnel.spawned.called).toBe(true));
      tunnel.child?.stdout.push("https://real-fs.trycloudflare.com\n");
      const handle = await handlePromise;
      expect(handle.url).toBe("https://real-fs.trycloudflare.com");
      expect(await readFile(join(dir, "2026.11.2", "cloudflared"))).toEqual(bytes);
      const mode = (await stat(join(dir, "2026.11.2", "cloudflared"))).mode;
      expect(mode & 0o111).not.toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });

  it("deletes the file through the real filesystem on a mismatch", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cloudflared-realfs-mismatch-"));
    try {
      const bytes = Buffer.from("fake-linux-binary");
      const meta = releaseMeta("2026.11.2", [
        { name: "cloudflared-linux-amd64", digest: `sha256:${"0".repeat(64)}` },
      ]);
      const fetchFn = vi.fn(
        fetchReturning({ meta }, { "https://example.test/cloudflared-linux-amd64": bytes }),
      );
      const provider = new CloudflaredProvider({
        cacheDir: dir,
        platform: "linux",
        arch: "x64",
        fetchFn: fetchFn as never,
        spawnFn: vi.fn(() => fakeChild() as never) as never,
        pathEnv: "",
        isInteractive: () => true,
        confirmFn: vi.fn(async () => true),
      });
      await expect(provider.start(3000)).rejects.toThrow(/SHA-256 mismatch/);
      expect(existsSync(join(dir, "2026.11.2", "cloudflared"))).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });
});

describe("CloudflaredProvider extraction failure", () => {
  it("still fails the mismatch when the cleanup unlink fails", async () => {
    const bytes = Buffer.from("fake-linux-binary");
    const meta = releaseMeta("2026.11.2", [
      { name: "cloudflared-linux-amd64", digest: `sha256:${"0".repeat(64)}` },
    ]);
    const fetchFn = vi.fn(
      fetchReturning({ meta }, { "https://example.test/cloudflared-linux-amd64": bytes }),
    );
    const fake = fakeFs();
    const fs = {
      ...fake.fs,
      unlink: async () => {
        throw new Error("unlink failed");
      },
    };
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      fetchFn: fetchFn as never,
      fs,
      spawnFn: vi.fn(() => fakeChild() as never) as never,
    });
    await expect(provider.start(3000)).rejects.toThrow(/SHA-256 mismatch/);
  });

  it("still fails the tarball mismatch when the cleanup unlink fails", async () => {
    const bytes = Buffer.from("fake-tgz");
    const meta = releaseMeta("2026.11.2", [
      { name: "cloudflared-darwin-arm64.tgz", digest: `sha256:${"0".repeat(64)}` },
    ]);
    const fetchFn = vi.fn(
      fetchReturning({ meta }, { "https://example.test/cloudflared-darwin-arm64.tgz": bytes }),
    );
    const fake = fakeFs();
    const fs = {
      ...fake.fs,
      unlink: async () => {
        throw new Error("unlink failed");
      },
    };
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      platform: "darwin",
      arch: "arm64",
      fetchFn: fetchFn as never,
      fs,
      spawnFn: vi.fn(() => fakeChild() as never) as never,
    });
    await expect(provider.start(3000)).rejects.toThrow(/SHA-256 mismatch/);
  });

  it("rejects with a readable error when the tar child cannot start", async () => {
    const bytes = Buffer.from("fake-tgz");
    const meta = releaseMeta("2026.11.2", [
      { name: "cloudflared-darwin-arm64.tgz", digest: `sha256:${sha256(bytes)}` },
    ]);
    const tarChild = fakeChild();
    const fetchFn = vi.fn(
      fetchReturning({ meta }, { "https://example.test/cloudflared-darwin-arm64.tgz": bytes }),
    );
    const spawnFn = vi.fn(() => tarChild as never);
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      platform: "darwin",
      arch: "arm64",
      fetchFn: fetchFn as never,
      fs: fakeFs().fs,
      spawnFn: spawnFn as never,
    });
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalled());
    tarChild.emit("error", new Error("spawn failed"));
    await expect(handlePromise).rejects.toThrow(/Could not extract cloudflared: spawn failed/);
  });
  it("rejects with a readable error when the tar exits non-zero", async () => {
    const bytes = Buffer.from("fake-tgz");
    const meta = releaseMeta("2026.11.2", [
      { name: "cloudflared-darwin-arm64.tgz", digest: `sha256:${sha256(bytes)}` },
    ]);
    const tarChild = fakeChild();
    const fetchFn = vi.fn(
      fetchReturning({ meta }, { "https://example.test/cloudflared-darwin-arm64.tgz": bytes }),
    );
    const spawnFn = vi.fn((file: string) => {
      if (file === "tar") return tarChild as never;
      return fakeChild() as never;
    });
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      platform: "darwin",
      arch: "arm64",
      fetchFn: fetchFn as never,
      fs: fakeFs().fs,
      spawnFn: spawnFn as never,
    });
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalled());
    tarChild.emit("exit", 3);
    await expect(handlePromise).rejects.toThrow(/Extracting cloudflared failed \(code 3\)/);
  });
});

describe("CloudflaredProvider without a stdout stream", () => {
  it("rejects when the tunnel child carries no stdout", async () => {
    const child = fakeChild();
    const noStream = Object.create(child, { stdout: { value: undefined, writable: true } });
    const spawnFn = vi.fn(() => noStream as never);
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      pathEnv: "/bin",
      fs: fakeFs((path) => path === "/bin/cloudflared").fs,
      spawnFn: spawnFn as never,
    });
    await expect(provider.start(3000)).rejects.toThrow(/without a stdout stream/);
  });
});

describe("CloudflaredProvider with default options", () => {
  it("refuses with the manual-install hint without any injection", async () => {
    const provider = new CloudflaredProvider();
    await expect(provider.start(3000)).rejects.toThrow(/github\.com\/cloudflare\/cloudflared/);
  });

  it("refuses with the manual-install hint when PATH is unset", async () => {
    const saved = process.env.PATH;
    delete process.env.PATH;
    try {
      const provider = new CloudflaredProvider();
      await expect(provider.start(3000)).rejects.toThrow(/github\.com\/cloudflare\/cloudflared/);
    } finally {
      process.env.PATH = saved;
    }
  });
});

describe("uncovered branches", () => {
  it("refuses when the asset digest is a string but not 64 hex chars", async () => {
    const bytes = Buffer.from("fake-linux-binary");
    const meta = releaseMeta("2026.11.2", [
      { name: "cloudflared-linux-amd64", digest: "sha256:abcd" },
    ]);
    const fetchFn = vi.fn(
      fetchReturning({ meta }, { "https://example.test/cloudflared-linux-amd64": bytes }),
    );
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      fetchFn: fetchFn as never,
      spawnFn: vi.fn(() => fakeChild() as never) as never,
    });
    await expect(provider.start(3000)).rejects.toThrow(/no SHA-256 digest/);
  });

  it("falls back to the latest directory when the release carries no tag", async () => {
    const bytes = Buffer.from("fake-linux-binary");
    const meta = releaseMeta("", [
      { name: "cloudflared-linux-amd64", digest: `sha256:${sha256(bytes)}` },
    ]);
    const fetchFn = vi.fn(
      fetchReturning({ meta }, { "https://example.test/cloudflared-linux-amd64": bytes }),
    );
    const fake = fakeFs();
    const tunnel = tunnelFake();
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      fetchFn: fetchFn as never,
      fs: fake.fs,
      spawnFn: tunnel.spawnFn as never,
    });
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => expect(tunnel.spawned.called).toBe(true));
    tunnel.child.stdout.push("https://fallback-tag.trycloudflare.com\n");
    const handle = await handlePromise;
    expect(handle.url).toBe("https://fallback-tag.trycloudflare.com");
    expect(fake.writes).toEqual([
      { path: "/cache/partygame/cloudflared/latest/cloudflared", data: bytes },
    ]);
  });

  it("rejects with a readable error when the tar exits with a signal instead of a code", async () => {
    const bytes = Buffer.from("fake-tgz");
    const meta = releaseMeta("2026.11.2", [
      { name: "cloudflared-darwin-arm64.tgz", digest: `sha256:${sha256(bytes)}` },
    ]);
    const tarChild = fakeChild();
    const fetchFn = vi.fn(
      fetchReturning({ meta }, { "https://example.test/cloudflared-darwin-arm64.tgz": bytes }),
    );
    const spawnFn = vi.fn(() => tarChild as never);
    const provider = new CloudflaredProvider({
      ...defaultOptions(),
      platform: "darwin",
      arch: "arm64",
      fetchFn: fetchFn as never,
      fs: fakeFs().fs,
      spawnFn: spawnFn as never,
    });
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalled());
    tarChild.emit("exit", null, "SIGTERM");
    await expect(handlePromise).rejects.toThrow(/Extracting cloudflared failed \(code none\)/);
  });
});
