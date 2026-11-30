import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { LocalhostRunProvider, type SshTunnelFs } from "../../src/providers/sshTunnel.js";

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
  const fs: SshTunnelFs = { existsSync: (path: string) => existing(path) };
  return { fs };
};

const PATH = "/usr/bin:/bin";
const sshOnPath = (path: string) => path === "/usr/bin/ssh";

const defaultOptions = (overrides: Record<string, unknown> = {}) => ({
  pathEnv: PATH,
  fs: fakeFs(sshOnPath).fs,
  readyTimeoutMs: 30_000,
  ...overrides,
});

describe("LocalhostRunProvider spawn", () => {
  it("spawns ssh with the free free-tunnel argv and resolves the URL from its output", async () => {
    const tunnelChild = fakeChild();
    const spawnCalls: { command: string[]; env: Record<string, string> }[] = [];
    const spawnFn = vi.fn(
      (_file: string, args: string[], opts: { env?: Record<string, string> }) => {
        spawnCalls.push({ command: [_file, ...args], env: opts?.env ?? {} });
        return tunnelChild as never;
      },
    );
    const provider = new LocalhostRunProvider({
      ...defaultOptions(),
      spawnFn: spawnFn as never,
    });
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalled());
    expect(spawnCalls[0]?.command).toEqual([
      "ssh",
      "-o",
      "StrictHostKeyChecking=accept-new",
      "-o",
      "ConnectTimeout=30",
      "-o",
      "ServerAliveInterval=60",
      "-R",
      "80:127.0.0.1:3000",
      "nokey@localhost.run",
    ]);
    tunnelChild.stdout.push(
      "...\ne2c9f01827bab8.localhost.run tunneled with tls termination, https://e2c9f01827bab8.app.lhr.life\n",
    );
    const handle = await handlePromise;
    expect(handle.url).toBe("https://e2c9f01827bab8.app.lhr.life");
  });

  it("refuses with the install hint when ssh is not on PATH", async () => {
    const spawnFn = vi.fn();
    const provider = new LocalhostRunProvider({
      ...defaultOptions(),
      fs: fakeFs(() => false).fs,
      spawnFn: spawnFn as never,
    });
    await expect(provider.start(3000)).rejects.toThrow(/ssh/i);
    expect(spawnFn).not.toHaveBeenCalled();
  });

  it("rejects when ssh exits before reporting a public URL and leaves nothing running", async () => {
    const tunnelChild = fakeChild();
    const spawnFn = vi.fn(() => tunnelChild as never);
    const provider = new LocalhostRunProvider({
      ...defaultOptions(),
      spawnFn: spawnFn as never,
    });
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalled());
    tunnelChild.emit("exit", 2, null);
    await expect(handlePromise).rejects.toThrow(/exited before reporting a public URL/);
  });

  it("rejects when ssh never reports a URL within the budget and stops the process", async () => {
    const tunnelChild = fakeChild();
    const spawnFn = vi.fn(() => tunnelChild as never);
    const provider = new LocalhostRunProvider({
      ...defaultOptions(),
      spawnFn: spawnFn as never,
      readyTimeoutMs: 50,
    });
    await expect(provider.start(3000)).rejects.toThrow(/did not report a public URL/);
    expect(tunnelChild.kill).toHaveBeenCalled();
  });

  it("rejects when ssh cannot start", async () => {
    const tunnelChild = fakeChild();
    const spawnFn = vi.fn(() => tunnelChild as never);
    const provider = new LocalhostRunProvider({
      ...defaultOptions(),
      spawnFn: spawnFn as never,
    });
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalled());
    tunnelChild.emit("error", new Error("spawn failed"));
    await expect(handlePromise).rejects.toThrow(/ssh could not start: spawn failed/);
  });
});

describe("LocalhostRunProvider tunnel", () => {
  it("stops the ssh process on demand", async () => {
    const tunnelChild = fakeChild();
    const spawnFn = vi.fn(() => tunnelChild as never);
    const provider = new LocalhostRunProvider({
      ...defaultOptions(),
      spawnFn: spawnFn as never,
    });
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalled());
    tunnelChild.stdout.push("https://stops-later.app.lhr.life\n");
    const handle = await handlePromise;
    expect(handle.url).toBe("https://stops-later.app.lhr.life");
    handle.stop();
    expect(tunnelChild.kill).toHaveBeenCalled();
  });

  it("reports a tunnel that dies after it started through onEnded", async () => {
    const onEnded = vi.fn();
    const tunnelChild = fakeChild();
    const spawnFn = vi.fn(() => tunnelChild as never);
    const provider = new LocalhostRunProvider({
      ...defaultOptions(),
      spawnFn: spawnFn as never,
    });
    provider.onEnded = onEnded;
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalled());
    tunnelChild.stdout.push("https://dies-later.app.lhr.life\n");
    const handle = await handlePromise;
    expect(handle.url).toBe("https://dies-later.app.lhr.life");
    tunnelChild.exitCode = 1;
    tunnelChild.emit("exit", 1, null);
    await vi.waitFor(() => expect(onEnded).toHaveBeenCalled());
    expect(onEnded.mock.calls[0]?.[0]).toMatch(/ssh exited unexpectedly/);
  });

  it("rejects when the ssh child carries no stdout", async () => {
    const child = fakeChild();
    const noStream = Object.create(child, { stdout: { value: undefined, writable: true } });
    const spawnFn = vi.fn(() => noStream as never);
    const provider = new LocalhostRunProvider({
      ...defaultOptions(),
      spawnFn: spawnFn as never,
    });
    await expect(provider.start(3000)).rejects.toThrow(/without a stdout stream/);
  });
});

describe("LocalhostRunProvider with default options", () => {
  it("refuses with the install hint when PATH is unset", async () => {
    const saved = process.env.PATH;
    delete process.env.PATH;
    try {
      const provider = new LocalhostRunProvider();
      await expect(provider.start(3000)).rejects.toThrow(/localhost-run/);
    } finally {
      process.env.PATH = saved;
    }
  });
});

describe("LocalhostRunProvider URL parsing", () => {
  it("ignores a docs URL printed before the tunnel URL", async () => {
    const tunnelChild = fakeChild();
    const spawnFn = vi.fn(() => tunnelChild as never);
    const provider = new LocalhostRunProvider({
      ...defaultOptions(),
      spawnFn: spawnFn as never,
    });
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalled());
    tunnelChild.stdout.push("docs https://example.com/docs\nsee https://real.app.lhr.life\n");
    const handle = await handlePromise;
    expect(handle.url).toBe("https://real.app.lhr.life");
  });
});

describe("LocalhostRunProvider on Windows", () => {
  it("looks for ssh.exe when the platform is win32", async () => {
    const tunnelChild = fakeChild();
    const spawnFn = vi.fn(() => tunnelChild as never);
    const provider = new LocalhostRunProvider({
      ...defaultOptions(),
      platform: "win32",
      fs: fakeFs((path) => path === "/usr/bin/ssh.exe").fs,
      spawnFn: spawnFn as never,
    });
    const handlePromise = provider.start(3000);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalled());
    tunnelChild.stdout.push("https://win.app.lhr.life\n");
    const handle = await handlePromise;
    expect(handle.url).toBe("https://win.app.lhr.life");
  });

  it("refuses when only the bare ssh name exists on Windows", async () => {
    const spawnFn = vi.fn();
    const provider = new LocalhostRunProvider({
      ...defaultOptions(),
      platform: "win32",
      fs: fakeFs((path) => path === "/usr/bin/ssh").fs,
      spawnFn: spawnFn as never,
    });
    await expect(provider.start(3000)).rejects.toThrow(/ssh is not on PATH/);
    expect(spawnFn).not.toHaveBeenCalled();
  });
});
