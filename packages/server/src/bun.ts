import { BunWebSockets } from "@colyseus/bun-websockets";
// @ts-expect-error - Bun ships no TypeScript declarations in this repo
import { serve } from "bun";
import { buildApiEntry } from "./apiEntry.js";
import {
  createGameServer,
  DEFAULT_MAX_PAYLOAD_BYTES,
  type ExpressApp,
  type GameServerOptions,
  warnRateLimit,
} from "./createGameServer.js";
import { createJoinThrottle } from "./joinThrottle.js";
import { RateLimiter, resolveRateLimits } from "./RateLimiter.js";
import { resolveStartOptions, type StartPorts } from "./resolveStartOptions.js";
import { mountStaticAndApi } from "./staticHandler.js";

/** Options for `startServer`: the `GameServerOptions` (minus `transport`) plus the listening ports. */
export type StartServerOptions = Omit<GameServerOptions, "transport"> & StartPorts;

/** Bun entry point: WebSocket game server plus the code-resolution API. */
export async function startServer(options: StartServerOptions) {
  const resolved = resolveStartOptions(options, process.env);
  const { port, apiPort } = resolved;
  const { handler, host } = buildApiEntry(resolved, process.env);
  // Single-origin mode: the game port serves the built client, the code API and the game server.
  const staticDir = resolved.staticDir;
  const express =
    staticDir !== undefined
      ? (app: ExpressApp) => mountStaticAndApi(app, handler, staticDir)
      : undefined;
  // The per-address connect throttle has to ride the custom transport explicitly (the default
  // transport gets it inside createGameServer). It honors the same mode and logger as every other
  // rate limit, so observe mode reports and lets through instead of refusing.
  const rateLimits = resolveRateLimits(options.rateLimits);
  const joinLimiter = new RateLimiter({
    mode: rateLimits.mode,
    ...(rateLimits.mode === "observe"
      ? { onObserve: (key) => warnRateLimit(key, options.logger) }
      : {}),
  });
  const server = createGameServer({
    ...options,
    roomCodeService: resolved.roomCodeService,
    ...(resolved.trustProxy !== undefined ? { trustProxy: resolved.trustProxy } : {}),
    ...(express !== undefined ? { express } : {}),
    transport: new BunWebSockets({
      path: "/",
      maxPayloadLength: options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES,
      beforeUpgrade: createJoinThrottle({
        rateLimiter: joinLimiter,
        bucket: rateLimits.join,
        trustProxy: resolved.trustProxy === true,
      }),
    }),
  });
  // In single-origin mode the API is served by the game server's own transport, so no separate
  // Bun listener is opened; the handle reports the game port for it.
  let api: ReturnType<typeof serve> | undefined;
  if (staticDir === undefined) {
    api = serve({
      port: apiPort,
      hostname: host ?? "127.0.0.1",
      fetch: (req: Request) => {
        const remoteAddress = api?.requestIP(req)?.address;
        return handler(req, remoteAddress === undefined ? {} : { remoteAddress });
      },
    });
  }
  try {
    await server.listen(port);
  } catch (error) {
    // A failed game-server bind must not leave the code API listening.
    api?.stop();
    throw error;
  }
  return { server, api };
}
