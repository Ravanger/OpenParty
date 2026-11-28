import type { Server as HttpServer } from "node:http";
import { matchMaker, type Room, type Server } from "@colyseus/core";
import { type Room as ClientRoom, ColyseusSDK } from "@colyseus/sdk";
import { noopLogger } from "@openparty/core";
import { PROTOCOL_VERSION } from "@openparty/shared";
import { buildApiEntry } from "../apiEntry.js";
import { bootGameServer } from "../bootGameServer.js";
import type { ExpressApp, GameServerOptions } from "../createGameServer.js";
import { serveApi as serveApiOnNode } from "../node.js";
import { closeHttpServer, freePort } from "../probe.js";
import { RoomCodeService } from "../services/RoomCodeService.js";
import { mountStaticAndApi } from "../staticHandler.js";

/** Record every message of `type` a client room receives. */
export function collectMessages(client: ClientRoom, type: string): unknown[] {
  const received: unknown[] = [];
  client.onMessage(type, (payload: unknown) => {
    received.push(payload);
  });
  return received;
}

/** Options for joining a test room as one player or spectator. */
export interface TestJoinOptions {
  playerId: string;
  name?: string;
  spectator?: boolean;
  /** Bounded data for the game's `canJoin` hook, forwarded to the room as `joinData`. */
  joinData?: Record<string, string | number | boolean>;
}

/** Servers booted by {@link bootTestServer} that have not been shut down yet. */
const liveTestServers = new Set<TestServer>();

/** A game server on a free port, plus an SDK to talk to it. Always `shutdown()` in `afterAll`. */
export class TestServer {
  private readonly apis: HttpServer[] = [];

  constructor(
    readonly server: Server,
    readonly sdk: ColyseusSDK,
    readonly roomCodeService: RoomCodeService,
    /** WebSocket URL of the booted server, for clients other than `sdk`. */
    readonly endpoint: string,
  ) {}

  private readonly seatSecrets = new Map<string, string>();

  /** The stable per-playerId seat secret this server's joins send; a test reconnect reuses it. */
  seatSecretFor(playerId: string): string {
    let secret = this.seatSecrets.get(playerId);
    if (secret === undefined) {
      secret = crypto.randomUUID() + crypto.randomUUID();
      this.seatSecrets.set(playerId, secret);
    }
    return secret;
  }

  /** Create a room server-side; resolves with the live room object for state inspection. */
  async createRoom(roomName: string, options: Record<string, unknown> = {}): Promise<Room> {
    const listing = await matchMaker.createRoom(roomName, {
      ...options,
      protocolVersion: PROTOCOL_VERSION,
    });
    return matchMaker.getLocalRoomById(listing.roomId) as Room;
  }

  /** Join `room` as a player (or a spectator). Send `SET_NAME` yourself to become ready. */
  join(room: Room, options: TestJoinOptions): Promise<ClientRoom> {
    return this.sdk.joinById(room.roomId, {
      ...options,
      seatSecret: this.seatSecretFor(options.playerId),
      protocolVersion: PROTOCOL_VERSION,
    });
  }

  /** Like {@link TestServer.join}, with the client state typed as `stateClass`. */
  joinAs<TState>(
    room: Room,
    options: TestJoinOptions,
    stateClass: new () => TState,
  ): Promise<ClientRoom<unknown, TState>> {
    return this.sdk.joinById<TState>(
      room.roomId,
      {
        ...options,
        seatSecret: this.seatSecretFor(options.playerId),
        protocolVersion: PROTOCOL_VERSION,
      },
      stateClass,
    );
  }

  /** Start the `/api/resolve-code` HTTP API for this server's rooms on a free port; stopped by `shutdown()`. */
  async serveApi(): Promise<number> {
    const port = await freePort();
    this.apis.push(
      await serveApiOnNode(this.roomCodeService, {
        port,
        host: "127.0.0.1",
        // Suites resolve codes rapidly from one address; keep the production throttle from tripping.
        rateLimits: { resolveCode: { rate: 100, burst: 1000 } },
      }),
    );
    return port;
  }

  /** Dispose every room; call between tests that share a server. */
  async cleanup(): Promise<void> {
    await Promise.all(matchMaker.disconnectAll());
  }

  /** Closes the test server and its APIs; call it in `afterAll`. */
  async shutdown(): Promise<void> {
    liveTestServers.delete(this);
    await Promise.all(
      this.apis.map((api) => {
        api.closeAllConnections();
        return closeHttpServer(api);
      }),
    );
    await this.server.gracefullyShutdown(false);
  }
}

/**
 * Boot a server for `options.games` with no transport override. Defaults are short so tests stay fast.
 * When `staticDir` is given, the game port serves the built client and the code API too
 * (single-origin mode: one port, no separate API listener). Only one may be live per process.
 */
export async function bootTestServer(
  options: Omit<GameServerOptions, "transport"> & { staticDir?: string },
): Promise<TestServer> {
  if (liveTestServers.size > 0) {
    throw new Error(
      "bootTestServer: only one test server may be live per process; call shutdown() first",
    );
  }
  const { staticDir, ...rest } = options;
  const roomCodeService =
    options.roomCodeService ?? new RoomCodeService(undefined, options.roomCodeLength);
  const port = await freePort();
  const server = await bootGameServer(
    {
      reconnectMs: 1000,
      emptyRoomGraceMs: 30_000,
      greet: false,
      gracefullyShutdown: false,
      // Suites make many connections from one address; keep the production throttle from tripping,
      // and let the caller narrow it (address-limit tests do exactly that).
      rateLimits: { join: { rate: 100, burst: 1000 }, ...options.rateLimits },
      ...rest,
      roomCodeService,
      // Silent under test unless the suite opts in with its own logger.
      logger: options.logger ?? noopLogger,
      ...(staticDir !== undefined
        ? {
            express: (app: ExpressApp) =>
              mountStaticAndApi(
                app,
                buildApiEntry({ ...rest, roomCodeService }, process.env).handler,
                staticDir,
              ),
          }
        : {}),
    },
    port,
  );
  const endpoint = `ws://127.0.0.1:${port}`;
  const testServer = new TestServer(server, new ColyseusSDK(endpoint), roomCodeService, endpoint);
  liveTestServers.add(testServer);
  return testServer;
}
