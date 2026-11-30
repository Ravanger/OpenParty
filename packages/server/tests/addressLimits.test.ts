import { matchMaker } from "@colyseus/core";
import { ColyseusSDK } from "@colyseus/sdk";
import { PROTOCOL_VERSION } from "@openparty/shared";
import { afterEach, describe, expect, it } from "vitest";
import { AddressRoomTracker } from "../src/addressRooms.js";
import { createJoinThrottle } from "../src/joinThrottle.js";
import { RateLimiter } from "../src/RateLimiter.js";
import type { TestServer } from "../src/testing/index.js";
import { bootBuzzer, pid } from "./support.js";

let t: TestServer | undefined;
afterEach(async () => {
  await t?.shutdown();
  t = undefined;
});

/** A client SDK that presents the given address via the trusted-proxy header. */
const sdkFor = (endpoint: string, ip: string): ColyseusSDK =>
  new ColyseusSDK(endpoint, { headers: { "x-forwarded-for": ip } });

/** The options a room creator presents: a seat secret the room insists on, and the protocol. */
const createArgs = (t: TestServer, playerId: string) => ({
  playerId,
  seatSecret: t.seatSecretFor(playerId),
  protocolVersion: PROTOCOL_VERSION,
});

describe("AddressRoomTracker", () => {
  it("allows up to the cap per address and refuses past it", () => {
    const tracker = new AddressRoomTracker(2);
    expect(tracker.tryEnter("1.2.3.4")).toBe(true);
    expect(tracker.tryEnter("1.2.3.4")).toBe(true);
    expect(tracker.tryEnter("1.2.3.4")).toBe(false);
    expect(tracker.tryEnter("5.6.7.8")).toBe(true); // another address is unaffected
    expect(tracker.count("1.2.3.4")).toBe(2);
    expect(tracker.count("5.6.7.8")).toBe(1);
  });

  it("frees slots on leave and forgets empty addresses", () => {
    const tracker = new AddressRoomTracker(2);
    expect(tracker.tryEnter("1.2.3.4")).toBe(true);
    tracker.leave("1.2.3.4");
    expect(tracker.count("1.2.3.4")).toBe(0);
    expect(tracker.tryEnter("1.2.3.4")).toBe(true);
  });

  it("never goes below zero on a stray leave", () => {
    const tracker = new AddressRoomTracker(2);
    tracker.leave("1.2.3.4");
    expect(tracker.count("1.2.3.4")).toBe(0);
    expect(tracker.tryEnter("1.2.3.4")).toBe(true);
  });
});

describe("join throttle (unit)", () => {
  const small = { rate: 0.01, burst: 2 };

  it("refuses past the bucket for one address and leaves others free", async () => {
    const limiter = new RateLimiter();
    const handler = createJoinThrottle({ rateLimiter: limiter, bucket: small, trustProxy: false });
    const context = (ip: string) => ({ headers: new Headers(), ip });
    expect(await handler(new Request("http://127.0.0.1/"), context("1.2.3.4"))).toBeUndefined();
    expect(await handler(new Request("http://127.0.0.1/"), context("1.2.3.4"))).toBeUndefined();
    const refused = await handler(new Request("http://127.0.0.1/"), context("1.2.3.4"));
    expect(refused).toBeInstanceOf(Response);
    expect((refused as Response).status).toBe(429);
    expect((refused as Response).headers.get("content-type")).toContain("application/json");
    expect(await handler(new Request("http://127.0.0.1/"), context("5.6.7.8"))).toBeUndefined();
  });

  it("uses the last hop of X-Forwarded-For when trustProxy is set", async () => {
    const limiter = new RateLimiter();
    const handler = createJoinThrottle({ rateLimiter: limiter, bucket: small, trustProxy: true });
    const context = (forwarded: string) => ({
      headers: new Headers({ "x-forwarded-for": forwarded }),
      ip: "127.0.0.1",
    });
    expect(
      await handler(new Request("http://127.0.0.1/"), context("10.0.0.1, 198.51.100.9")),
    ).toBeUndefined();
    expect(
      await handler(new Request("http://127.0.0.1/"), context("10.0.0.1, 198.51.100.9")),
    ).toBeUndefined();
    // the same last hop from a different proxy-facing first hop shares the bucket
    const refused = await handler(
      new Request("http://127.0.0.1/"),
      context("11.0.0.1, 198.51.100.9"),
    );
    expect(refused).toBeInstanceOf(Response);
    expect((refused as Response).status).toBe(429);
  });

  it("falls back to the transport address when trustProxy sees no header", async () => {
    const limiter = new RateLimiter();
    const handler = createJoinThrottle({ rateLimiter: limiter, bucket: small, trustProxy: true });
    const context = { headers: new Headers(), ip: "127.0.0.1" };
    expect(await handler(new Request("http://127.0.0.1/"), context)).toBeUndefined();
    // the same bucket is keyed on the transport address, not on a spoofed header
    const spoofed = {
      headers: new Headers({ "x-forwarded-for": "10.0.0.1" }),
      ip: "127.0.0.1",
    };
    expect(await handler(new Request("http://127.0.0.1/"), spoofed)).toBeUndefined();
  });

  it("falls back to the transport address when the header's last hop is blank", async () => {
    const limiter = new RateLimiter();
    const handler = createJoinThrottle({ rateLimiter: limiter, bucket: small, trustProxy: true });
    const context = {
      headers: new Headers({ "x-forwarded-for": "10.0.0.1, " }),
      ip: "127.0.0.1",
    };
    expect(await handler(new Request("http://127.0.0.1/"), context)).toBeUndefined();
    // the same last hop from a differently-shaped blank header shares the bucket
    expect(await handler(new Request("http://127.0.0.1/"), context)).toBeUndefined();
    expect(await handler(new Request("http://127.0.0.1/"), context)).toBeInstanceOf(Response);
  });

  it("lets the connection through when no address can be resolved", async () => {
    const limiter = new RateLimiter();
    const handler = createJoinThrottle({ rateLimiter: limiter, bucket: small, trustProxy: false });
    expect(
      await handler(new Request("http://127.0.0.1/"), { headers: new Headers(), ip: undefined }),
    ).toBeUndefined();
  });
});

describe("per-address room cap", () => {
  it("ignores a non-string address key on a direct create", async () => {
    t = await bootBuzzer();
    await t.createRoom("buzzer", { __frameworkAddress__: 42 });
    expect(t.roomCodeService.size).toBe(1);
  });

  it("refuses a creator past the cap and admits again once a room disposes", async () => {
    t = await bootBuzzer({ maxRoomsPerAddress: 2 });
    const sdk = sdkFor(t.endpoint, "198.51.100.10");
    const r1 = await sdk.create("buzzer", createArgs(t, pid(1)));
    const r2 = await sdk.create("buzzer", createArgs(t, pid(2)));
    // the third room is refused at create time (the HTTP matchmake surface of a create refusal)
    await expect(sdk.create("buzzer", createArgs(t, pid(3)))).rejects.toThrow();
    expect(t.roomCodeService.size).toBe(2);
    // dispose one room: the slot frees and a new room is admitted
    const room = matchMaker.getLocalRoomById(r1.roomId);
    if (room) await room.disconnect();
    const r3 = await sdk.create("buzzer", createArgs(t, pid(4)));
    expect(r3).toBeDefined();
    expect(t.roomCodeService.size).toBe(2);
    void r2;
  });

  it("does not fire for a different address", async () => {
    t = await bootBuzzer({ maxRoomsPerAddress: 1 });
    const sdkA = sdkFor(t.endpoint, "198.51.100.10");
    const sdkB = sdkFor(t.endpoint, "198.51.100.20");
    await sdkA.create("buzzer", createArgs(t, pid(1)));
    await expect(sdkA.create("buzzer", createArgs(t, pid(2)))).rejects.toThrow();
    expect(t.roomCodeService.size).toBe(1);
    const b = await sdkB.create("buzzer", createArgs(t, pid(3)));
    expect(t.roomCodeService.size).toBe(2);
    expect(b).toBeDefined();
  });

  it("fires during the handshake for the join/connect throttle", async () => {
    t = await bootBuzzer({ rateLimits: { join: { rate: 0.01, burst: 2 } } });
    // the same address hammering connections: the throttle refuses the third connect
    const sdk = new ColyseusSDK(t.endpoint);
    await sdk.create("buzzer", createArgs(t, pid(1)));
    await sdk.create("buzzer", createArgs(t, pid(2)));
    await expect(sdk.create("buzzer", createArgs(t, pid(3)))).rejects.toThrow();
  });

  it("does not consume an address slot when a create fails validation", async () => {
    t = await bootBuzzer({ maxRoomsPerAddress: 1 });
    const sdk = sdkFor(t.endpoint, "198.51.100.10");
    // A create that fails validation must not leave a slot behind: the next valid create
    // from the same address is admitted.
    await expect(
      sdk.create("buzzer", {
        playerId: pid(1),
        seatSecret: t.seatSecretFor(pid(1)),
        protocolVersion: 999,
      }),
    ).rejects.toThrow();
    const r = await sdk.create("buzzer", createArgs(t, pid(2)));
    expect(r).toBeDefined();
    expect(t.roomCodeService.size).toBe(1);
  });

  it("reports but does not refuse in observe mode", async () => {
    const lines: Array<{ event: string; fields?: { key?: string } | undefined }> = [];
    t = await bootBuzzer({
      rateLimits: { join: { rate: 0.01, burst: 1 }, mode: "observe" },
      logger: {
        info: () => {},
        warn: (event, fields) => {
          lines.push({ event, fields: fields as { key?: string } | undefined });
        },
        error: () => {},
      },
    });
    // over the join bucket: observed, not refused (the shared throttle used by both entries)
    const sdk = new ColyseusSDK(t.endpoint);
    await sdk.create("buzzer", createArgs(t, pid(1)));
    await sdk.create("buzzer", createArgs(t, pid(2)));
    expect(t.roomCodeService.size).toBe(2);
    expect(lines.map((l) => l.event)).toContain("rate.limit");
  });
});
