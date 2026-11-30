import type { ServerResponse } from "node:http";
import type { AuthContext, BeforeUpgradeHandler, ServerOptions, Transport } from "@colyseus/core";
import { createTextFilter, type FilterLevel, type TextFilter } from "@openparty/content/filter";
import type { GameDefinition, Logger } from "@openparty/core";
import { ROOM_CODE_LENGTH, ROOM_CODE_MAX_LENGTH } from "@openparty/shared";
import { assertSyncedFields, type BaseGameState } from "@openparty/shared/schema";
import { AddressRoomTracker } from "./addressRooms.js";
import { GameColyseusServer } from "./gameTransport.js";
import { createJoinThrottle, resolveClientAddress } from "./joinThrottle.js";
import { jsonLineLogger } from "./logger.js";
import {
  RateLimiter,
  type RateLimits,
  type ResolvedRateLimits,
  resolveRateLimits,
  type TokenBucket,
} from "./RateLimiter.js";
import { GameRoom, type GameRoomConfig } from "./rooms/GameRoom.js";
import { RoomCodeService } from "./services/RoomCodeService.js";

export {
  DEFAULT_ACTION_BUCKET,
  DEFAULT_EXPORT_REPLAY_BUCKET,
  DEFAULT_JOIN_BUCKET,
  DEFAULT_RESOLVE_CODE_BUCKET,
  DEFAULT_SET_NAME_BUCKET,
  resolveRateLimits,
} from "./RateLimiter.js";

/** The private create-options key carrying the creator's address from `onAuth` to `onCreate`. Never leaves the server. */
export const FRAMEWORK_ADDRESS_KEY = "__frameworkAddress__";

const FILTER_LEVEL_ORDER: readonly FilterLevel[] = ["off", "moderate", "strict"];

/** The stricter of two filter levels. */
function stricterLevel(a: FilterLevel, b: FilterLevel): FilterLevel {
  return FILTER_LEVEL_ORDER.indexOf(a) >= FILTER_LEVEL_ORDER.indexOf(b) ? a : b;
}

/** The `filterLevel` of `definition` floored at `minLevel`. */
function withFilterFloor(
  definition: GameDefinition<BaseGameState, unknown, unknown>,
  minLevel: FilterLevel,
): GameDefinition<BaseGameState, unknown, unknown> {
  const original = definition.filterLevel;
  return {
    ...definition,
    filterLevel:
      original === undefined
        ? () => minLevel
        : (options) => stricterLevel(original(options), minLevel),
  };
}

/** The minimal slice of an Express application the entries register on: a catch-all `use` for every path the matchmake router does not claim. */
export interface ExpressApp {
  use(handler: (req: ExpressRequest, res: ExpressResponse) => void | Promise<void>): ExpressApp;
}

/** The request the express callback reads: the path and method of the incoming request. */
export interface ExpressRequest {
  url: string;
  method: string;
  headers: Record<string, string | string[] | undefined>;
  socket: { remoteAddress: string };
}

/** The response the express callback writes: the transport's Node response, which is also a Writable. */
export type ExpressResponse = ServerResponse;

/** One game the server hosts under `roomName`. */
export interface HostedGame {
  roomName: string;
  definition: GameDefinition<BaseGameState, unknown, unknown>;
  stateClass: new () => BaseGameState;
  /**
   * The state's public fields. Every field of `stateClass` that is neither listed here nor tagged
   * `.view()` (fields of `BaseGameState` excepted) fails startup in {@link createGameServer}.
   */
  publicFields?: readonly string[];
}

/** Options for `createGameServer`; every field except `games` has a default. */
export interface GameServerOptions {
  games: HostedGame[];
  /** Shared with the API handler so `/api/resolve-code` sees the same rooms. Defaults to a fresh one. */
  roomCodeService?: RoomCodeService;
  /** Omit under Node/Vitest to use Colyseus' bundled WebSocket transport. */
  transport?: Transport;
  /**
   * Largest WebSocket frame the server accepts, in bytes. Frames above it close only that
   * connection (code 1009) and leave the room untouched. Default {@link DEFAULT_MAX_PAYLOAD_BYTES}.
   */
  maxPayloadBytes?: number;
  /**
   * Maximum number of concurrent rooms across all games; a create beyond it closes with the
   * `SERVER_FULL` code (4429). Default {@link DEFAULT_MAX_ROOMS}; `Infinity` removes the cap.
   */
  maxRooms?: number;
  /**
   * Maximum number of rooms one remote address may own at once; a create past it closes with the
   * `ADDRESS_LIMIT` code (4427). Default {@link DEFAULT_MAX_ROOMS_PER_ADDRESS}; `Infinity` removes
   * the cap. The address is resolved at matchmake time (proxy headers behind a trusted proxy);
   * a direct creator with no address carries no key and is not capped.
   */
  maxRoomsPerAddress?: number;
  /**
   * Floor for every game's text-filter level: the effective level is the stricter of each game's
   * own level and this one. When set and no `textFilter` is given, the server also creates the
   * default text filter ({@link createTextFilter}) so the floored level has something to check
   * names and answers against.
   */
  minTextFilterLevel?: FilterLevel;
  /**
   * Letters in a freshly generated room code: a whole number from {@link ROOM_CODE_LENGTH} (4, the
   * LAN default) to {@link ROOM_CODE_MAX_LENGTH} (8). Online deployments should raise it so codes
   * are hard to guess. Applies to a freshly created {@link RoomCodeService}; an explicitly passed
   * `roomCodeService` keeps its own length. Default {@link ROOM_CODE_LENGTH}.
   */
  roomCodeLength?: number;
  /** How long a dropped player's seat is held. Default 60 s. */
  reconnectMs?: number;
  /** How long an empty room lives before it is disposed. Default 120 s. */
  emptyRoomGraceMs?: number;
  /**
   * Most phase transitions a room keeps as replay snapshots, recorded only while the game keeps an
   * action log (a bundle needs both halves). Once the log outgrows the bound the export answers
   * the fixed refusal instead of shipping a truncated bundle. Default {@link DEFAULT_MAX_REPLAY_TRANSITIONS}.
   */
  maxReplayTransitions?: number;
  /**
   * Spectator (audience) connections a room admits on top of `maxPlayers`. The room's `maxClients`
   * is `maxPlayers + audienceSlots`, so once it is full Colyseus refuses further joins. Default
   * {@link DEFAULT_AUDIENCE_SLOTS}.
   */
  audienceSlots?: number;
  /** When set, player names are checked against it at join and on `SET_NAME`, at the level of each game's `filterLevel`. */
  textFilter?: TextFilter;
  /**
   * Key the per-address throttle and room cap on the last hop of `X-Forwarded-For` (a trusted
   * reverse proxy stamps it) instead of the transport-resolved address. Only for servers behind
   * a trusted proxy; a direct server must leave it off. Default `false`.
   */
  trustProxy?: boolean;
  /**
   * How often Colyseus patches state to clients, in ms: a whole number from 10 (100 Hz) to 1000
   * (1 Hz). Omitted keeps the library default (50 ms, 20 Hz). Lower it for smooth real-time motion,
   * raise it for a room that only needs occasional updates.
   */
  patchRateMs?: number;
  /**
   * Per-player and per-address rate limits ({@link RateLimits}). Every room enforces the action,
   * SET_NAME and EXPORT_REPLAY buckets through one shared limiter; the HTTP entries enforce
   * `resolveCode` on `/api/resolve-code` (429 with `Retry-After`).
   */
  rateLimits?: RateLimits;
  /** Structured lifecycle logger for every room. Defaults to {@link jsonLineLogger} (one JSON line per event on stdout). */
  logger?: Logger;
  /** Print the Colyseus start-up banner when the server listens. Default `true`; tests turn it off. */
  greet?: boolean;
  /**
   * Registers routes on the transport's express app — the mounting point for single-origin mode.
   * Matchmake routes (`/matchmake/*` and `/__healthcheck`) are answered before this app runs, so
   * register one catch-all `use` for everything else; with a root route present, the router does
   * not claim `/` either. Called once before the server binds.
   */
  express?: (app: ExpressApp) => Promise<void> | void;
  /**
   * Register Colyseus' process signal handlers (`SIGINT`, `SIGTERM`, ...) that shut the server down
   * gracefully. Default `true`; a process that starts many servers (a test worker) turns it off and
   * calls `gracefullyShutdown` itself.
   */
  gracefullyShutdown?: boolean;
}

/** Default time in milliseconds a dropped player's seat is held. */
export const DEFAULT_RECONNECT_MS = 60_000;
/** Default time in milliseconds an empty room lives before it is disposed. */
export const DEFAULT_EMPTY_ROOM_GRACE_MS = 120_000;
/** Default maximum number of concurrent rooms across all games. */
export const DEFAULT_MAX_ROOMS = 100;
/** Default spectator (audience) slots per room, on top of the game's `maxPlayers`. */
export const DEFAULT_AUDIENCE_SLOTS = 32;
/** Default largest accepted WebSocket frame (bytes); the transports' own default, now made explicit. */
export const DEFAULT_MAX_PAYLOAD_BYTES = 4096;
/** Default most phase transitions a room keeps as replay snapshots; no normal party reaches it. */
export const DEFAULT_MAX_REPLAY_TRANSITIONS = 5_000;
/** Default maximum number of rooms one address may own at once. */
export const DEFAULT_MAX_ROOMS_PER_ADDRESS = 5;

/** Smallest accepted `patchRateMs` (100 Hz) and largest (1 Hz). */
const MIN_PATCH_RATE_MS = 10;
const MAX_PATCH_RATE_MS = 1000;

/** The `patchRateMs` to apply, or `undefined` to keep the library default; throws on an unusable value. */
function resolvePatchRate(patchRateMs: number | undefined): number | undefined {
  if (patchRateMs === undefined) return undefined;
  if (
    !Number.isInteger(patchRateMs) ||
    patchRateMs < MIN_PATCH_RATE_MS ||
    patchRateMs > MAX_PATCH_RATE_MS
  ) {
    throw new Error(
      `patchRateMs must be a whole number from ${MIN_PATCH_RATE_MS} to ${MAX_PATCH_RATE_MS}`,
    );
  }
  return patchRateMs;
}

/** The `roomCodeLength` to apply, validating the accepted range; throws on an unusable value. */
function resolveRoomCodeLength(roomCodeLength: number | undefined): number {
  if (roomCodeLength === undefined) return ROOM_CODE_LENGTH;
  if (
    !Number.isInteger(roomCodeLength) ||
    roomCodeLength < ROOM_CODE_LENGTH ||
    roomCodeLength > ROOM_CODE_MAX_LENGTH
  ) {
    throw new Error(
      `roomCodeLength must be a whole number from ${ROOM_CODE_LENGTH} to ${ROOM_CODE_MAX_LENGTH}`,
    );
  }
  return roomCodeLength;
}

/** The per-address room cap to apply, or `undefined` to remove it; throws on an unusable value. */
function resolveMaxRoomsPerAddress(maxRoomsPerAddress: number | undefined): number | undefined {
  if (maxRoomsPerAddress === undefined) return DEFAULT_MAX_ROOMS_PER_ADDRESS;
  if (maxRoomsPerAddress === Infinity) return undefined;
  if (!Number.isInteger(maxRoomsPerAddress) || maxRoomsPerAddress < 1) {
    throw new Error(
      "maxRoomsPerAddress must be a whole number of at least 1, or Infinity to remove the cap",
    );
  }
  return maxRoomsPerAddress;
}

/**
 * Reports one observed (not enforced) limit hit. With a `logger` it writes the structured line
 * `rate.limit { key }` through it; without one it falls back to `console.warn`.
 */
export function warnRateLimit(key: string, logger?: Logger): void {
  if (logger !== undefined) {
    logger.warn("rate.limit", { key });
    return;
  }
  console.warn(`[rate-limit] ${key} is over its limit`);
}

/**
 * The per-address connect throttle for the WebSocket handshake: the `join` bucket over the resolved
 * `mode`, reporting through `logger` in observe mode (refusing in enforce mode). Both transport
 * paths build it through this factory, so the Bun entry's custom transport cannot drift from the
 * default one. A shared `rateLimiter` is honored (the default transport reuses the room's action
 * limiter); otherwise a fresh one is built.
 */
export function buildJoinThrottle(options: {
  rateLimits: ResolvedRateLimits;
  logger: Logger;
  trustProxy: boolean;
  /** The limiter to share with other buckets; a fresh one when omitted. */
  rateLimiter?: RateLimiter;
}): BeforeUpgradeHandler {
  const limiter =
    options.rateLimiter ??
    new RateLimiter({
      mode: options.rateLimits.mode,
      ...(options.rateLimits.mode === "observe"
        ? { onObserve: (key) => warnRateLimit(key, options.logger) }
        : {}),
    });
  return createJoinThrottle({
    rateLimiter: limiter,
    bucket: options.rateLimits.join,
    trustProxy: options.trustProxy,
  });
}

/** The limiter and resolved bucket the HTTP entries use to throttle `/api/resolve-code`. */
export function createResolveCodeThrottle(
  rateLimits?: RateLimits,
  logger?: Logger,
): {
  limiter: RateLimiter;
  bucket: TokenBucket;
} {
  const resolved = resolveRateLimits(rateLimits);
  return {
    limiter: new RateLimiter({
      mode: resolved.mode,
      ...(resolved.mode === "observe" ? { onObserve: (key) => warnRateLimit(key, logger) } : {}),
    }),
    bucket: resolved.resolveCode,
  };
}

/** Colyseus server with one {@link GameRoom} per game. */
export function createGameServer(options: GameServerOptions): GameColyseusServer {
  const roomCodeLength = resolveRoomCodeLength(options.roomCodeLength);
  const maxRoomsPerAddress = resolveMaxRoomsPerAddress(options.maxRoomsPerAddress);
  const roomCodeService = options.roomCodeService ?? new RoomCodeService(undefined, roomCodeLength);
  const trustProxy = options.trustProxy === true;
  const processOptions: ServerOptions = {
    ...(options.greet !== undefined ? { greet: options.greet } : {}),
    ...(options.gracefullyShutdown !== undefined
      ? { gracefullyShutdown: options.gracefullyShutdown }
      : {}),
  };
  const rateLimits = resolveRateLimits(options.rateLimits);
  const logger = options.logger ?? jsonLineLogger();
  const rateLimiter = new RateLimiter({
    mode: rateLimits.mode,
    ...(rateLimits.mode === "observe" ? { onObserve: (key) => warnRateLimit(key, logger) } : {}),
  });
  const defaultTransportOptions: ServerOptions & {
    maxPayload?: number;
    beforeUpgrade?: BeforeUpgradeHandler;
  } = {
    ...processOptions,
    maxPayload: options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES,
    // The per-address connect throttle wraps the default transport; a caller-supplied transport
    // must pass `beforeUpgrade` itself (the Bun entry does).
    beforeUpgrade: buildJoinThrottle({ rateLimits, logger, trustProxy, rateLimiter }),
  };
  const express = options.express !== undefined ? { express: options.express } : {};
  const server = new GameColyseusServer(
    options.transport
      ? { ...processOptions, transport: options.transport, ...express }
      : { ...defaultTransportOptions, ...express },
  );
  const patchRateMs = resolvePatchRate(options.patchRateMs);
  const addressRooms =
    maxRoomsPerAddress === undefined ? undefined : new AddressRoomTracker(maxRoomsPerAddress);
  const textFilter =
    options.textFilter ??
    (options.minTextFilterLevel !== undefined ? createTextFilter() : undefined);
  for (const game of options.games) {
    assertSyncedFields(game.stateClass, game.publicFields ?? []);
    const definition =
      options.minTextFilterLevel !== undefined
        ? withFilterFloor(game.definition, options.minTextFilterLevel)
        : game.definition;
    const config: GameRoomConfig = {
      definition,
      stateClass: game.stateClass,
      roomCodeService,
      reconnectMs: options.reconnectMs ?? DEFAULT_RECONNECT_MS,
      emptyRoomGraceMs: options.emptyRoomGraceMs ?? DEFAULT_EMPTY_ROOM_GRACE_MS,
      maxReplayTransitions: options.maxReplayTransitions ?? DEFAULT_MAX_REPLAY_TRANSITIONS,
      maxRooms: options.maxRooms ?? DEFAULT_MAX_ROOMS,
      audienceSlots: options.audienceSlots ?? DEFAULT_AUDIENCE_SLOTS,
      ...(textFilter !== undefined ? { textFilter } : {}),
      ...(patchRateMs !== undefined ? { patchRateMs } : {}),
      rateLimiter,
      rateLimits,
      logger,
      ...(addressRooms !== undefined ? { addressRooms } : {}),
    };
    server.define(
      game.roomName,
      class extends GameRoom {
        constructor() {
          super(config);
        }
        /**
         * Hands the creator's address to the room through a private create option (which `onCreate`
         * reads and strips). The address is resolved from the matchmake context: the last hop of
         * `X-Forwarded-For` behind a trusted proxy, otherwise the first-hop headers (a direct
         * create with none carries no key and is not capped). Not returned — `authData` would leak
         * to the client.
         */
        static async onAuth(
          _token: string,
          clientOptions: Record<string, unknown>,
          context: AuthContext,
        ): Promise<boolean> {
          const address = resolveClientAddress(context, trustProxy);
          if (address !== undefined) clientOptions[FRAMEWORK_ADDRESS_KEY] = address;
          return true;
        }
      },
    );
  }
  return server;
}
