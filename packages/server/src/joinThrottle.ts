import type { AuthContext, BeforeUpgradeHandler } from "@colyseus/core";
import type { RateLimiter, TokenBucket } from "./RateLimiter.js";

/** Options shared by the per-address connect throttle and the per-address room cap. */
export interface AddressThrottleOptions {
  /** The shared limiter the bucket is taken from (`join:<address>` keys). */
  rateLimiter: RateLimiter;
  /** The bucket to take from. */
  bucket: TokenBucket;
  /** Whether the address must be keyed on the last hop of `X-Forwarded-For` (trusted proxy). */
  trustProxy: boolean;
}

/**
 * The client address a connection lands from, resolved the same way everywhere:
 * with `trustProxy` on, the last hop of `X-Forwarded-For` (a trusted proxy stamps it); otherwise
 * the transport-resolved address (`context.ip`: the first-hop proxy header or the socket address).
 */
export function resolveClientAddress(
  context: Readonly<AuthContext>,
  trustProxy: boolean,
): string | undefined {
  if (trustProxy) {
    const forwarded = context.headers.get("x-forwarded-for");
    if (forwarded !== undefined && forwarded !== null) {
      const last = forwarded.split(",").pop()?.trim();
      if (last !== undefined && last !== "") return last;
    }
  }
  return context.ip;
}

/**
 * The fixed 429 response a refused connection gets: a fixed JSON body, never any internal text.
 */
function refusedResponse(): Response {
  return new Response(JSON.stringify({ error: "Too many requests from this address" }), {
    status: 429,
    headers: { "content-type": "application/json" },
  });
}

/**
 * Builds the `beforeUpgrade` handler that throttles each address's WebSocket connections. The
 * handler returns a fixed 429 when the address is over its `bucket`, and lets the upgrade through
 * otherwise (and silently when no address can be resolved — never refuses on nothing).
 */
export function createJoinThrottle(options: AddressThrottleOptions): BeforeUpgradeHandler {
  return (_request, context) => {
    const address = resolveClientAddress(context, options.trustProxy);
    if (address === undefined) return;
    if (options.rateLimiter.take(`join:${address}`, options.bucket)) return;
    return refusedResponse();
  };
}
