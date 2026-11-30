import { beforeEach, describe, expect, it, vi } from "vitest";

const readlineSkies = vi.hoisted(() => {
  const state = { answer: "", closeCalls: 0, questionCalls: [] as string[] };
  return { state };
});

vi.mock("node:readline", () => ({
  createInterface: () => ({
    question: (question: string, callback: (answer: string) => void) => {
      readlineSkies.state.questionCalls.push(question);
      callback(readlineSkies.state.answer);
    },
    close: () => {
      readlineSkies.state.closeCalls += 1;
    },
  }),
}));

import { CloudflaredProvider } from "../../src/providers/cloudflared.js";

describe("CloudflaredProvider default confirmation", () => {
  beforeEach(() => {
    readlineSkies.state.closeCalls = 0;
    readlineSkies.state.questionCalls.length = 0;
  });

  it("answers y as yes and closes the readline interface", async () => {
    readlineSkies.state.answer = "y";
    const provider = new CloudflaredProvider({
      platform: "linux",
      arch: "x64",
      isInteractive: () => true,
      pathEnv: "",
      cacheDir: "/unused",
      fs: {
        existsSync: () => false,
        mkdir: async () => {},
        writeFile: async () => {},
        unlink: async () => {},
        chmod: async () => {},
      },
      fetchFn: vi.fn(async (url: string | URL | Request) => {
        if (String(url).includes("releases/latest")) {
          return new Response(
            JSON.stringify({
              tag_name: "2026.11.2",
              assets: [
                {
                  name: "cloudflared-linux-amd64",
                  browser_download_url: "https://example.test/x",
                  digest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response("x", { status: 200 });
      }) as never,
      spawnFn: vi.fn(() => {
        throw new Error("not used");
      }) as never,
    });
    await expect(provider.start(3000)).rejects.toThrow(/SHA-256 mismatch/);
    expect(readlineSkies.state.questionCalls.length).toBe(1);
    expect(readlineSkies.state.closeCalls).toBe(1);
  });

  it("answers n as no", async () => {
    readlineSkies.state.answer = "n";
    const provider = new CloudflaredProvider({
      platform: "linux",
      arch: "x64",
      isInteractive: () => true,
      pathEnv: "",
      cacheDir: "/unused",
      fs: {
        existsSync: () => false,
        mkdir: async () => {},
        writeFile: async () => {},
        unlink: async () => {},
        chmod: async () => {},
      },
    });
    await expect(provider.start(3000)).rejects.toThrow(/github\.com\/cloudflare\/cloudflared/);
    expect(readlineSkies.state.closeCalls).toBe(1);
  });
});
