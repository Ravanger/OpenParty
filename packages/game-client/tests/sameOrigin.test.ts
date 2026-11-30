import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bootTestServer, type TestServer, waitUntil } from "@openparty/server/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GameConnectionManager } from "../src/GameConnectionManager.svelte.js";
import { clientConfig } from "../src/urls.js";
import { GAMES, PressState, ROOM } from "./fixtures/pressGame.js";

let t: TestServer;
let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "same-origin-"));
  const dist = join(root, "dist");
  await mkdir(dist);
  await writeFile(join(dist, "index.html"), "<h1>built client</h1>");
  await writeFile(join(dist, "app.js"), "console.log(1)");
  t = await bootTestServer({ games: GAMES, reconnectMs: 2000, staticDir: dist });
});

afterAll(async () => {
  await t.shutdown();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const origin = (): string => t.endpoint.replace(/^ws:\/\//, "http://");

describe("a client built with VITE_SAME_ORIGIN", () => {
  it("joins a room using only window.location.origin", async () => {
    const base = origin();
    vi.stubGlobal("window", {
      location: { hostname: "127.0.0.1", protocol: "http:", origin: base },
    });
    const { resolveEndpoints } = clientConfig({ VITE_SAME_ORIGIN: "1" });
    const { endpoint, apiPort, apiBase } = resolveEndpoints();
    expect(endpoint).toBe(base);
    expect(apiBase).toBe(base);
    const manager = new GameConnectionManager<PressState>({
      endpoint,
      roomName: ROOM,
      apiPort,
      ...(apiBase === undefined ? {} : { apiBase }),
      storagePrefix: "same-origin",
      rootSchema: PressState,
    });
    try {
      await manager.create();
      await waitUntil(() => manager.roomCode !== undefined, "the room code synced");
      // The room-code lookup went through the same origin, one port serving everything.
      const guest = new GameConnectionManager<PressState>({
        endpoint,
        roomName: ROOM,
        ...(apiBase === undefined ? {} : { apiBase }),
        storagePrefix: "same-origin-guest",
        rootSchema: PressState,
      });
      await guest.join((manager.roomCode as string).toLowerCase());
      await waitUntil(() => guest.state?.players.size === 2, "two seats");
      expect(guest.state?.players.size).toBe(2);
      guest.dispose();
    } finally {
      manager.dispose();
      vi.unstubAllGlobals();
    }
  });
});
