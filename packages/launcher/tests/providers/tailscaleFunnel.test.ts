import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  type TailscaleFunnelFs,
  TailscaleFunnelProvider,
} from "../../src/providers/tailscaleFunnel.js";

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

const fakeFs = (existing: (path: string) => boolean = () => false) => {
  const fs: TailscaleFunnelFs = { existsSync: (path: string) => existing(path) };
  return { fs };
};

const PATH = "/usr/bin:/bin";

const defaultOptions = (overrides: Record<string, unknown> = {}) => ({
  pathEnv: PATH,
  fs: fakeFs((path) => path === "/usr/bin/tailscale").fs,
  readyTimeoutMs: 30_000,
  ...overrides,
});

describe("TailscaleFunnelProvider spawn", () => {
  it("spawns tailscale funnel with the right argv and resolves the URL from its output", async () => {
    const tunnelChild = fakeChild();
    const spawnCalls: string[][] = [];
    const spawnFn = vi.fn((_file: string, args: string[]) => {
      spawnCalls.push([_file, ...args]);
      return tunnelChild as never;
    });
    const provider = new TailscaleFunnelProvider({
      ...defaultOptions(),
      spawnFn: spawnFn as never,
    });
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalled());
    expect(spawnCalls[0]).toEqual([
      "tailscale",
      "funnel",
      "--yes",
      "--https=443",
      "127.0.0.1:3000",
    ]);
    tunnelChild.stdout.push(
      "Available on the internet:\nhttps://amelie-workstation.pango-lin.ts.net\n\n|-- / proxy http://127.0.0.1:3000\n",
    );
    const handle = await handlePromise;
    expect(handle.url).toBe("https://amelie-workstation.pango-lin.ts.net");
  });

  it("refuses with the install hint when tailscale is not on PATH", async () => {
    const spawnFn = vi.fn();
    const provider = new TailscaleFunnelProvider({
      ...defaultOptions(),
      fs: fakeFs(() => false).fs,
      spawnFn: spawnFn as never,
    });
    await expect(provider.start(3000)).rejects.toThrow(/tailscale/i);
    expect(spawnFn).not.toHaveBeenCalled();
  });

  it("rejects when tailscale exits before reporting a public URL and leaves nothing running", async () => {
    const tunnelChild = fakeChild();
    const spawnFn = vi.fn(() => tunnelChild as never);
    const provider = new TailscaleFunnelProvider({
      ...defaultOptions(),
      spawnFn: spawnFn as never,
    });
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalled());
    tunnelChild.emit("exit", 2, null);
    await expect(handlePromise).rejects.toThrow(/exited before reporting a public URL/);
  });

  it("rejects when tailscale never reports a URL within the budget and stops the process", async () => {
    const tunnelChild = fakeChild();
    const spawnFn = vi.fn(() => tunnelChild as never);
    const provider = new TailscaleFunnelProvider({
      ...defaultOptions(),
      spawnFn: spawnFn as never,
      readyTimeoutMs: 50,
    });
    await expect(provider.start(3000)).rejects.toThrow(/did not report a public URL/);
    expect(tunnelChild.kill).toHaveBeenCalled();
  });

  it("rejects when tailscale cannot start", async () => {
    const tunnelChild = fakeChild();
    const spawnFn = vi.fn(() => tunnelChild as never);
    const provider = new TailscaleFunnelProvider({
      ...defaultOptions(),
      spawnFn: spawnFn as never,
    });
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalled());
    tunnelChild.emit("error", new Error("spawn failed"));
    await expect(handlePromise).rejects.toThrow(/tailscale funnel could not start: spawn failed/);
  });
});

describe("TailscaleFunnelProvider tunnel", () => {
  it("stops the process on demand", async () => {
    const tunnelChild = fakeChild();
    const spawnFn = vi.fn(() => tunnelChild as never);
    const provider = new TailscaleFunnelProvider({
      ...defaultOptions(),
      spawnFn: spawnFn as never,
    });
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalled());
    tunnelChild.stdout.push("https://stops-later.pango-lin.ts.net\n");
    const handle = await handlePromise;
    expect(handle.url).toBe("https://stops-later.pango-lin.ts.net");
    handle.stop();
    expect(tunnelChild.kill).toHaveBeenCalled();
  });

  it("reports a tunnel that dies after it started through onEnded", async () => {
    const onEnded = vi.fn();
    const tunnelChild = fakeChild();
    const spawnFn = vi.fn(() => tunnelChild as never);
    const provider = new TailscaleFunnelProvider({
      ...defaultOptions(),
      spawnFn: spawnFn as never,
    });
    provider.onEnded = onEnded;
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalled());
    tunnelChild.stdout.push("https://dies-later.pango-lin.ts.net\n");
    const handle = await handlePromise;
    expect(handle.url).toBe("https://dies-later.pango-lin.ts.net");
    tunnelChild.exitCode = 1;
    tunnelChild.emit("exit", 1, null);
    await vi.waitFor(() => expect(onEnded).toHaveBeenCalled());
    expect(onEnded.mock.calls[0]?.[0]).toMatch(/tailscale exited unexpectedly/);
  });

  it("rejects when the child carries no stdout", async () => {
    const child = fakeChild();
    const noStream = Object.create(child, { stdout: { value: undefined, writable: true } });
    const spawnFn = vi.fn(() => noStream as never);
    const provider = new TailscaleFunnelProvider({
      ...defaultOptions(),
      spawnFn: spawnFn as never,
    });
    await expect(provider.start(3000)).rejects.toThrow(/without a stdout stream/);
  });
});

describe("TailscaleFunnelProvider with default options", () => {
  it("refuses with the install hint when PATH is unset", async () => {
    const saved = process.env.PATH;
    delete process.env.PATH;
    try {
      const provider = new TailscaleFunnelProvider();
      await expect(provider.start(3000)).rejects.toThrow(/tailscale-funnel/);
    } finally {
      process.env.PATH = saved;
    }
  });
});

describe("TailscaleFunnelProvider URL parsing", () => {
  it("ignores a docs URL printed before the tunnel URL", async () => {
    const tunnelChild = fakeChild();
    const spawnFn = vi.fn(() => tunnelChild as never);
    const provider = new TailscaleFunnelProvider({
      ...defaultOptions(),
      spawnFn: spawnFn as never,
    });
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalled());
    tunnelChild.stdout.push(
      "docs https://example.com/docs\nAvailable on the internet:\nhttps://win.pango-lin.ts.net\n",
    );
    const handle = await handlePromise;
    expect(handle.url).toBe("https://win.pango-lin.ts.net");
  });
});

describe("TailscaleFunnelProvider on Windows", () => {
  it("looks for tailscale.exe when the platform is win32", async () => {
    const tunnelChild = fakeChild();
    const spawnFn = vi.fn(() => tunnelChild as never);
    const provider = new TailscaleFunnelProvider({
      ...defaultOptions(),
      platform: "win32",
      fs: fakeFs((path) => path === "/usr/bin/tailscale.exe").fs,
      spawnFn: spawnFn as never,
    });
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalled());
    tunnelChild.stdout.push("https://win.pango-lin.ts.net\n");
    const handle = await handlePromise;
    expect(handle.url).toBe("https://win.pango-lin.ts.net");
  });

  it("refuses when only the bare tailscale name exists on Windows", async () => {
    const spawnFn = vi.fn();
    const provider = new TailscaleFunnelProvider({
      ...defaultOptions(),
      platform: "win32",
      fs: fakeFs((path) => path === "/usr/bin/tailscale").fs,
      spawnFn: spawnFn as never,
    });
    await expect(provider.start(3000)).rejects.toThrow(/tailscale is not on PATH/);
    expect(spawnFn).not.toHaveBeenCalled();
  });
});
