import { t as schemaField } from "@colyseus/schema";
import { ColyseusSDK } from "@colyseus/sdk";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { type LogFields, type Logger, noopLogger } from "@openparty/core";
import { CLOSE_CODES, RoomCodeSchema } from "@openparty/shared";
import { BaseGameState } from "@openparty/shared/schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildJoinThrottle,
  createGameServer,
  createResolveCodeThrottle,
  DEFAULT_MAX_PAYLOAD_BYTES,
  resolveRateLimits,
  warnRateLimit,
} from "../src/createGameServer.js";
import { listenGameServer } from "../src/gameTransport.js";
import { freePort } from "../src/probe.js";
import { RoomCodeService } from "../src/services/RoomCodeService.js";
import { bootTestServer, TestServer, waitUntil } from "../src/testing/index.js";
import { BUZZER_PUBLIC_FIELDS, BuzzerGame, BuzzerState, PlainGame } from "./fixtures/buzzer.js";
import { bootBuzzer, GAMES, pid, startedRoom, stateOf } from "./support.js";

let t: TestServer | undefined;
afterEach(async () => {
  await t?.shutdown();
  t = undefined;
});

describe("createGameServer", () => {
  it("defines one room type per game with default timings and a fresh code service", async () => {
    expect(
      createGameServer({ greet: false, gracefullyShutdown: false, games: GAMES }),
    ).toBeDefined();
    t = await bootTestServer({ games: GAMES.map((game) => ({ ...game, roomName: "other" })) });
    const room = await t.createRoom("other");
    expect(RoomCodeSchema.safeParse(stateOf(room).roomCode).success).toBe(true);
  });

  it("accepts a transport, a shared code service and explicit timings", () => {
    const server = createGameServer({
      greet: false,
      gracefullyShutdown: false,
      games: GAMES,
      roomCodeService: new RoomCodeService(),
      transport: new WebSocketTransport(),
      reconnectMs: 10,
      emptyRoomGraceMs: 20,
    });
    expect(server).toBeDefined();
  });

  it("boots with an explicit transport and lets a client join", async () => {
    const roomCodeService = new RoomCodeService();
    const server = createGameServer({
      greet: false,
      gracefullyShutdown: false,
      games: GAMES,
      roomCodeService,
      transport: new WebSocketTransport(),
      reconnectMs: 1000,
      emptyRoomGraceMs: 30_000,
      logger: noopLogger,
    });
    const port = await freePort();
    await listenGameServer(server, port);
    const endpoint = `ws://127.0.0.1:${port}`;
    t = new TestServer(server, new ColyseusSDK(endpoint), roomCodeService, endpoint);
    const room = await t.createRoom("buzzer");
    const client = await t.joinAs(room, { playerId: "player-0001" }, BuzzerState);
    expect(client.state.buzzCount).toBe(0);
  });

  it("boots the test helper with a shared code service", async () => {
    const roomCodeService = new RoomCodeService();
    t = await bootTestServer({ games: GAMES, roomCodeService });
    expect(t.roomCodeService).toBe(roomCodeService);
  });

  it("refuses to host a state class with a field that is neither listed nor .view()-tagged", () => {
    const LeakingState = BaseGameState.extend(
      { leaky: schemaField.number().default(0) },
      "LeakingState",
    );
    expect(() =>
      createGameServer({
        greet: false,
        gracefullyShutdown: false,
        games: [{ roomName: "leak", definition: PlainGame, stateClass: LeakingState }],
      }),
    ).toThrow(/LeakingState[\s\S]*leaky/);
  });

  it("hosts a state class whose fields are all listed or .view()-tagged", () => {
    const CleanState = BaseGameState.extend(
      { open: schemaField.number().default(0), mine: schemaField.number().default(0).view() },
      "CleanState",
    );
    expect(
      createGameServer({
        greet: false,
        gracefullyShutdown: false,
        games: [
          {
            roomName: "clean",
            definition: PlainGame,
            stateClass: CleanState,
            publicFields: ["open"],
          },
        ],
      }),
    ).toBeDefined();
  });
});

/** Opens a raw WebSocket to `url`, sends one binary frame of `size` bytes, and resolves with the server's close code. */
const rawFrameCloseCode = (url: string, size: number): Promise<number> =>
  new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const timer = setTimeout(
      () => reject(new Error(`raw frame to ${url} did not close within 3s`)),
      3000,
    );
    socket.onopen = () => {
      socket.send(new Uint8Array(size));
    };
    socket.onclose = (event) => {
      clearTimeout(timer);
      resolve(event.code);
    };
  });

describe("websocket payload limit", () => {
  it("defaults to an explicit 4 KiB limit", () => {
    expect(DEFAULT_MAX_PAYLOAD_BYTES).toBe(4096);
  });

  it("closes an oversized frame with 1009 without harming the room", async () => {
    t = await bootBuzzer(); // default 4 KiB limit
    const { room, p1 } = await startedRoom(t);
    expect(stateOf(room).buzzCount).toBe(0);

    const code = await rawFrameCloseCode(`${t.endpoint}/buzzer`, 5_000);
    expect(code).toBe(1009);

    // the oversized frame never reached the room
    expect(stateOf(room).buzzCount).toBe(0);
    expect(stateOf(room).winner).toBe("");

    // the other player can still act
    p1.client.send("ACTION", { type: "BUZZ" });
    await waitUntil(() => stateOf(room).buzzCount === 1, "p1 could still buzz");
  });

  it("accepts a frame above the default when maxPayloadBytes is raised", async () => {
    t = await bootBuzzer({ maxPayloadBytes: 65_536 });
    const code = await rawFrameCloseCode(`${t.endpoint}/buzzer`, 10 * 1024);
    expect(code).not.toBe(1009); // under the raised limit, so it is not rejected as too big
  });
});

describe("rate limits", () => {
  it("resolves the documented defaults and keeps explicit overrides", () => {
    expect(resolveRateLimits()).toEqual({
      action: { rate: 10, burst: 20 },
      setName: { rate: 2, burst: 2 },
      resolveCode: { rate: 1, burst: 10 },
      exportReplay: { rate: 0.2, burst: 1 },
      join: { rate: 2, burst: 30 },
      mode: "enforce",
    });
    expect(resolveRateLimits({ action: { rate: 1, burst: 1 }, mode: "observe" })).toEqual({
      ...resolveRateLimits(),
      action: { rate: 1, burst: 1 },
      mode: "observe",
    });
  });

  it("reports an observed limit hit through console.warn when no logger is given", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      warnRateLimit("room-1:player-1:ACTION");
      expect(warn).toHaveBeenCalledWith("[rate-limit] room-1:player-1:ACTION is over its limit");
    } finally {
      warn.mockRestore();
    }
  });

  it("reports an observed limit hit through the given logger instead", () => {
    const lines: Array<{ event: string; fields?: LogFields | undefined }> = [];
    const logger: Logger = {
      info: () => {},
      warn: (event, fields) => {
        lines.push({ event, fields });
      },
      error: () => {},
    };
    warnRateLimit("room-1:player-1:ACTION", logger);
    expect(lines).toEqual([{ event: "rate.limit", fields: { key: "room-1:player-1:ACTION" } }]);
  });

  it("boots a server in observe mode", async () => {
    t = await bootBuzzer({ rateLimits: { mode: "observe" } });
    const room = await t.createRoom("buzzer");
    expect(room).toBeDefined();
  });

  it("builds the code API throttle from rateLimits", () => {
    const defaults = createResolveCodeThrottle();
    expect(defaults.bucket).toEqual({ rate: 1, burst: 10 });
    for (let i = 0; i < 10; ++i) {
      expect(defaults.limiter.take("1.2.3.4", defaults.bucket)).toBe(true);
    }
    expect(defaults.limiter.take("1.2.3.4", defaults.bucket)).toBe(false); // enforce by default

    const lines: Array<{ event: string; fields?: LogFields | undefined }> = [];
    const logger: Logger = {
      info: () => {},
      warn: (event, fields) => {
        lines.push({ event, fields });
      },
      error: () => {},
    };
    const observed = createResolveCodeThrottle(
      { resolveCode: { rate: 3, burst: 1 }, mode: "observe" },
      logger,
    );
    expect(observed.bucket).toEqual({ rate: 3, burst: 1 });
    expect(observed.limiter.take("5.6.7.8", observed.bucket)).toBe(true);
    expect(observed.limiter.take("5.6.7.8", observed.bucket)).toBe(true); // observed, not refused
    expect(lines).toEqual([{ event: "rate.limit", fields: { key: "5.6.7.8" } }]);
  });
});

describe("buildJoinThrottle", () => {
  it("builds an enforce-mode throttle that refuses over-limit addresses", async () => {
    const handler = buildJoinThrottle({
      rateLimits: resolveRateLimits({ join: { rate: 0.01, burst: 1 } }),
      logger: noopLogger,
      trustProxy: false,
    });
    const context = (ip: string) => ({ headers: new Headers(), ip });
    expect(await handler(new Request("http://127.0.0.1/"), context("1.2.3.4"))).toBeUndefined();
    const refused = await handler(new Request("http://127.0.0.1/"), context("1.2.3.4"));
    expect(refused).toBeInstanceOf(Response);
    expect((refused as Response).status).toBe(429);
  });

  it("observes through the resolved logger and lets connections through (the Bun wiring)", async () => {
    const lines: Array<{ event: string; fields?: LogFields | undefined }> = [];
    const logger: Logger = {
      info: () => {},
      warn: (event, fields) => {
        lines.push({ event, fields });
      },
      error: () => {},
    };
    const handler = buildJoinThrottle({
      rateLimits: resolveRateLimits({ join: { rate: 0.01, burst: 1 }, mode: "observe" }),
      logger,
      trustProxy: false,
    });
    const context = (ip: string) => ({ headers: new Headers(), ip });
    expect(await handler(new Request("http://127.0.0.1/"), context("1.2.3.4"))).toBeUndefined();
    expect(await handler(new Request("http://127.0.0.1/"), context("1.2.3.4"))).toBeUndefined();
    expect(lines).toEqual([{ event: "rate.limit", fields: { key: "join:1.2.3.4" } }]);
  });

  it("honors a shared limiter for the bucket it does not own", async () => {
    const { RateLimiter } = await import("../src/RateLimiter.js");
    const shared = new RateLimiter();
    const handler = buildJoinThrottle({
      rateLimits: resolveRateLimits({ join: { rate: 0.01, burst: 1 } }),
      logger: noopLogger,
      trustProxy: false,
      rateLimiter: shared,
    });
    const context = (ip: string) => ({ headers: new Headers(), ip });
    expect(await handler(new Request("http://127.0.0.1/"), context("1.2.3.4"))).toBeUndefined();
    // the shared limiter now holds the join bucket for this address
    expect(shared.size).toBe(1);
  });
});

describe("online defaults", () => {
  it("wires a longer room code length into the code service", async () => {
    t = await bootBuzzer({ roomCodeLength: 6 });
    const room = await t.createRoom("buzzer");
    expect(stateOf(room).roomCode).toHaveLength(6);
  });

  it("throws on a roomCodeLength outside the accepted range", () => {
    for (const bad of [0, 3, 9, 4.5, NaN]) {
      expect(() =>
        createGameServer({
          greet: false,
          gracefullyShutdown: false,
          games: GAMES,
          roomCodeLength: bad,
        }),
      ).toThrow(/roomCodeLength/);
    }
  });

  it("accepts the range endpoints (4 and 8)", () => {
    expect(() =>
      createGameServer({
        greet: false,
        gracefullyShutdown: false,
        games: GAMES,
        roomCodeLength: 4,
      }),
    ).not.toThrow();
    expect(() =>
      createGameServer({
        greet: false,
        gracefullyShutdown: false,
        games: GAMES,
        roomCodeLength: 8,
      }),
    ).not.toThrow();
  });

  it("throws on a maxRoomsPerAddress outside the accepted range", () => {
    for (const bad of [0, -1, 0.5, NaN, 0.1]) {
      expect(() =>
        createGameServer({
          greet: false,
          gracefullyShutdown: false,
          games: GAMES,
          maxRoomsPerAddress: bad,
        }),
      ).toThrow(/maxRoomsPerAddress/);
    }
  });

  it("accepts Infinity to remove the per-address room cap", () => {
    expect(() =>
      createGameServer({
        greet: false,
        gracefullyShutdown: false,
        games: GAMES,
        maxRoomsPerAddress: Infinity,
      }),
    ).not.toThrow();
  });

  it("floors a game that already filters at a weaker level, not its own level", async () => {
    const FilteredGame = { ...BuzzerGame, filterLevel: () => "moderate" as const };
    t = await bootTestServer({
      games: [
        {
          roomName: "filtered",
          definition: FilteredGame,
          stateClass: BuzzerState,
          publicFields: BUZZER_PUBLIC_FIELDS,
        },
      ],
      minTextFilterLevel: "strict",
    });
    const room = await t.createRoom("filtered");
    // mild at moderate, strong at the floor; refused under the strict floor
    await expect(t.join(room, { playerId: pid(1), name: "bastard" })).rejects.toMatchObject({
      code: CLOSE_CODES.CONTENT_REJECTED.code,
    });
  });

  it("never weakens a stricter level, only floors it", async () => {
    const StrictGame = { ...BuzzerGame, filterLevel: () => "strict" as const };
    t = await bootTestServer({
      games: [
        {
          roomName: "strict-game",
          definition: StrictGame,
          stateClass: BuzzerState,
          publicFields: BUZZER_PUBLIC_FIELDS,
        },
      ],
      minTextFilterLevel: "moderate",
    });
    const room = await t.createRoom("strict-game");
    // the game is already strict; the moderate floor must not weaken it
    await expect(t.join(room, { playerId: pid(1), name: "bastard" })).rejects.toMatchObject({
      code: CLOSE_CODES.CONTENT_REJECTED.code,
    });
  });

  it("floors each game's filter level at the configured minimum", async () => {
    t = await bootBuzzer({ minTextFilterLevel: "strict" });
    const room = await t.createRoom("buzzer");
    // the buzzer advertises no filter level (off); the server must floor it at strict
    await expect(t.join(room, { playerId: pid(1), name: "bastard" })).rejects.toMatchObject({
      code: CLOSE_CODES.CONTENT_REJECTED.code,
    });
  });
});

describe("patch rate", () => {
  it("sets the configured patchRateMs on the room", async () => {
    t = await bootTestServer({ games: GAMES, patchRateMs: 16 });
    const room = await t.createRoom("buzzer");
    expect(room.patchRate).toBe(16);
  });

  it("keeps the library default (50 ms, 20 Hz) when patchRateMs is omitted", async () => {
    t = await bootTestServer({ games: GAMES });
    const room = await t.createRoom("buzzer");
    expect(room.patchRate).toBe(50);
  });

  it("rejects a patchRateMs that is not a whole number from 10 to 1000", () => {
    const build = (patchRateMs: number): unknown =>
      createGameServer({ greet: false, gracefullyShutdown: false, games: GAMES, patchRateMs });
    for (const bad of [9, 1001, 16.5, Number.NaN]) {
      expect(() => build(bad)).toThrow("patchRateMs must be a whole number from 10 to 1000");
    }
    for (const ok of [10, 1000]) expect(build(ok)).toBeDefined();
  });
});
