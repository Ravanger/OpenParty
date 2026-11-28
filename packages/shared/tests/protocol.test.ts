import { describe, expect, it } from "vitest";
import {
  ACTION_NAME_PATTERN,
  ActionEnvelopeSchema,
  ClientMessage,
  END_GAME,
  ErrorCode,
  FRAMEWORK_OPTION_KEYS,
  isActionResult,
  isServerError,
  JOIN_DATA_KEY_MAX_LENGTH,
  JOIN_DATA_MAX_KEYS,
  JOIN_DATA_VALUE_MAX_LENGTH,
  JoinOptionsSchema,
  KICK_PLAYER,
  LOBBY_PHASE,
  MAX_SEATS,
  PlayerIdSchema,
  PROTOCOL_VERSION,
  ResolveCodeResponseSchema,
  RoomCodeSchema,
  RoomOptionsSchema,
  SET_OPTIONS,
  ServerMessage,
  SetNameSchema,
  START_GAME,
} from "../src/index.js";

describe("protocol constants", () => {
  it("exposes the current protocol version as a positive integer", () => {
    expect(Number.isInteger(PROTOCOL_VERSION)).toBe(true);
    expect(PROTOCOL_VERSION).toBeGreaterThan(0);
    expect(PROTOCOL_VERSION).toBe(1);
  });

  it("exposes message names, lobby phase and start action", () => {
    expect(ClientMessage).toEqual({
      SET_NAME: "SET_NAME",
      ACTION: "ACTION",
      EXPORT_REPLAY: "EXPORT_REPLAY",
    });
    expect(ServerMessage).toEqual({ ERROR: "ERROR" });
    expect(LOBBY_PHASE).toBe("Lobby");
    expect(START_GAME).toBe("START_GAME");
    expect(KICK_PLAYER).toBe("KICK_PLAYER");
    expect(SET_OPTIONS).toBe("SET_OPTIONS");
    expect(END_GAME).toBe("END_GAME");
  });

  it("lists every error code as its own name", () => {
    for (const [key, value] of Object.entries(ErrorCode)) expect(value).toBe(key);
    expect(Object.keys(ErrorCode).sort()).toEqual(
      [
        "BAD_REPLY",
        "CONNECTION_LOST",
        "CONTENT_REJECTED",
        "INTERNAL",
        "INVALID_ACTION",
        "KICKED",
        "NAME_TAKEN",
        "NOT_ACTIVE",
        "NOT_ALLOWED",
        "NOT_CONNECTED",
        "NOT_ENOUGH_PLAYERS",
        "RATE_LIMITED",
        "ROOM_NOT_FOUND",
        "UNAUTHORIZED",
        "GAME_PAUSED",
        "UNKNOWN_ACTION",
        "WRONG_PHASE",
      ].sort(),
    );
  });
});

describe("ACTION_NAME_PATTERN", () => {
  it("accepts SCREAMING_SNAKE_CASE up to 64 characters", () => {
    expect(ACTION_NAME_PATTERN.test("CAST_VOTE_2")).toBe(true);
    expect(ACTION_NAME_PATTERN.test(`A${"B".repeat(63)}`)).toBe(true);
    expect(ACTION_NAME_PATTERN.test(`A${"B".repeat(64)}`)).toBe(false);
    expect(ACTION_NAME_PATTERN.test("castVote")).toBe(false);
    expect(ACTION_NAME_PATTERN.test("2FAST")).toBe(false);
  });
});

describe("ActionEnvelopeSchema", () => {
  it("accepts SCREAMING_SNAKE_CASE types and keeps extra fields", () => {
    const parsed = ActionEnvelopeSchema.parse({ type: "CAST_VOTE", answerId: "a1" });
    expect(parsed).toEqual({ type: "CAST_VOTE", answerId: "a1" });
  });

  it.each(["", "lower", "1ABC", "A-B", "A".repeat(65)])("rejects type %j", (type) => {
    expect(ActionEnvelopeSchema.safeParse({ type }).success).toBe(false);
  });

  it("rejects a missing type", () => {
    expect(ActionEnvelopeSchema.safeParse({}).success).toBe(false);
  });

  it("accepts exactly 32 keys and rejects more", () => {
    const envelope = (extraKeys: number): Record<string, unknown> => {
      const obj: Record<string, unknown> = { type: "CAST_VOTE" };
      for (let i = 0; i < extraKeys; ++i) obj[`k${i}`] = i;
      return obj;
    };
    expect(ActionEnvelopeSchema.safeParse(envelope(31)).success).toBe(true);
    expect(ActionEnvelopeSchema.safeParse(envelope(32)).success).toBe(false);
  });
});

describe("SetNameSchema", () => {
  it("trims", () => expect(SetNameSchema.parse("  Ada  ")).toBe("Ada"));
  it("rejects blank", () => expect(SetNameSchema.safeParse("   ").success).toBe(false));
  it("rejects too long", () => expect(SetNameSchema.safeParse("x".repeat(21)).success).toBe(false));
  it("rejects control characters", () => {
    expect(SetNameSchema.safeParse("Ada\x00Bob").success).toBe(false);
    expect(SetNameSchema.safeParse("Ada\nBob").success).toBe(false);
  });
  it("rejects invisible and bidi-control characters", () => {
    expect(SetNameSchema.safeParse("\u200B").success).toBe(false); // zero-width space only
    expect(SetNameSchema.safeParse("Ada\u200B").success).toBe(false); // visible plus invisible
    expect(SetNameSchema.safeParse("Ada\u202EBob").success).toBe(false); // right-to-left override
    expect(SetNameSchema.safeParse("Ada\u2028Bob").success).toBe(false); // line separator
    expect(SetNameSchema.safeParse("Ada\u2029Bob").success).toBe(false); // paragraph separator
  });
  it("rejects a name made only of combining marks", () => {
    expect(SetNameSchema.safeParse("\u0301").success).toBe(false); // combining acute only: renders as nothing
  });
  it("accepts accented, emoji and CJK names", () => {
    expect(SetNameSchema.parse("José")).toBe("José");
    expect(SetNameSchema.parse("e\u0301")).toBe("e\u0301"); // decomposed é: the e carries the name
    expect(SetNameSchema.parse("🚀")).toBe("🚀");
    expect(SetNameSchema.parse("你好")).toBe("你好");
  });
  it("accepts 20 characters", () =>
    expect(SetNameSchema.safeParse("x".repeat(20)).success).toBe(true));
  it("counts the length in code points, so one emoji is one character", () => {
    expect(SetNameSchema.safeParse("🚀".repeat(20)).success).toBe(true);
    expect(SetNameSchema.safeParse("🚀".repeat(21)).success).toBe(false);
  });
});

describe("RoomCodeSchema", () => {
  it("accepts four to eight capital letters", () => {
    expect(RoomCodeSchema.safeParse("ABCD").success).toBe(true);
    expect(RoomCodeSchema.safeParse("ABCDEFGH").success).toBe(true);
    expect(RoomCodeSchema.safeParse("ABCDE").success).toBe(true);
  });
  it.each(["ABC", "abcd", "AB1D", "ABCDEFGHI"])("rejects %j", (code) => {
    expect(RoomCodeSchema.safeParse(code).success).toBe(false);
  });
});

describe("PlayerIdSchema", () => {
  it("accepts 8 to 64 characters", () => {
    expect(PlayerIdSchema.safeParse("a".repeat(8)).success).toBe(true);
    expect(PlayerIdSchema.safeParse("a".repeat(64)).success).toBe(true);
  });
  it("rejects outside the range", () => {
    expect(PlayerIdSchema.safeParse("a".repeat(7)).success).toBe(false);
    expect(PlayerIdSchema.safeParse("a".repeat(65)).success).toBe(false);
  });
  it("rejects reserved prototype property names", () => {
    const reserved = Object.getOwnPropertyNames(Object.prototype).filter(
      (name) => name.length >= 8 && name.length <= 64,
    );
    for (const name of reserved) {
      const result = PlayerIdSchema.safeParse(name);
      expect(result.success).toBe(false);
    }
  });
  it("rejects ids with characters outside [A-Za-z0-9_-]", () => {
    const invalid = ["abcdefg!", "abc defgh", "abc@defgh", "abc/defgh", "abc.defgh", "abcdefg#"];
    for (const id of invalid) {
      const result = PlayerIdSchema.safeParse(id);
      expect(result.success).toBe(false);
    }
  });
  it("accepts valid ids with A-Za-z0-9_-", () => {
    expect(PlayerIdSchema.safeParse("validID01").success).toBe(true);
    expect(PlayerIdSchema.safeParse("valid_id_01").success).toBe(true);
    expect(PlayerIdSchema.safeParse("valid-id-01").success).toBe(true);
    expect(PlayerIdSchema.safeParse("VALID_ID_01").success).toBe(true);
    expect(PlayerIdSchema.safeParse("12345678").success).toBe(true);
  });
});

describe("RoomOptionsSchema", () => {
  it("accepts a list of player ids, or none, and ignores game options", () => {
    expect(RoomOptionsSchema.parse({ seats: ["a".repeat(8)], totalRounds: 2 })).toEqual({
      seats: ["a".repeat(8)],
    });
    expect(RoomOptionsSchema.parse({})).toEqual({});
    expect(RoomOptionsSchema.safeParse({ seats: ["short"] }).success).toBe(false);
    expect(RoomOptionsSchema.safeParse({ seats: "a".repeat(8) }).success).toBe(false);
  });
  it("caps seats at MAX_SEATS", () => {
    const ids = Array.from({ length: MAX_SEATS + 1 }, (_, i) => `player-${i}-pad`);
    expect(RoomOptionsSchema.safeParse({ seats: ids.slice(1) }).success).toBe(true);
    expect(RoomOptionsSchema.safeParse({ seats: ids }).success).toBe(false);
  });
  it("accepts and preserves an optional protocolVersion, rejecting non-integers", () => {
    expect(RoomOptionsSchema.parse({ protocolVersion: 1 })).toEqual({ protocolVersion: 1 });
    expect(RoomOptionsSchema.safeParse({ protocolVersion: 1.5 }).success).toBe(false);
    expect(RoomOptionsSchema.safeParse({ protocolVersion: "1" }).success).toBe(false);
  });
});

describe("JoinOptionsSchema", () => {
  it("requires a valid playerId and allows optional name and spectator", () => {
    expect(JoinOptionsSchema.safeParse({ playerId: "a".repeat(8) }).success).toBe(true);
    expect(
      JoinOptionsSchema.parse({ playerId: "a".repeat(8), name: "Ada", spectator: true }),
    ).toEqual({ playerId: "a".repeat(8), name: "Ada", spectator: true });
    expect(JoinOptionsSchema.safeParse({}).success).toBe(false);
    expect(JoinOptionsSchema.safeParse({ playerId: "short" }).success).toBe(false);
  });
  it("validates name like SET_NAME", () => {
    const join = (name: string) => JoinOptionsSchema.safeParse({ playerId: "a".repeat(8), name });
    expect(join("x".repeat(20)).success).toBe(true);
    expect(join("x".repeat(21)).success).toBe(false);
    expect(join("Ada\u0007Bob").success).toBe(false);
  });
  it("accepts and preserves an optional protocolVersion, rejecting non-integers", () => {
    const id = "a".repeat(8);
    expect(JoinOptionsSchema.parse({ playerId: id, protocolVersion: 1 })).toEqual({
      playerId: id,
      protocolVersion: 1,
    });
    expect(JoinOptionsSchema.safeParse({ playerId: id, protocolVersion: 2.5 }).success).toBe(false);
    expect(JoinOptionsSchema.safeParse({ playerId: id, protocolVersion: "1" }).success).toBe(false);
  });

  it("accepts an optional seatSecret of 16 to 128 characters", () => {
    const id = "a".repeat(8);
    expect(JoinOptionsSchema.safeParse({ playerId: id, seatSecret: "x".repeat(15) }).success).toBe(
      false,
    );
    expect(JoinOptionsSchema.parse({ playerId: id, seatSecret: "x".repeat(16) })).toEqual({
      playerId: id,
      seatSecret: "x".repeat(16),
    });
    expect(JoinOptionsSchema.safeParse({ playerId: id, seatSecret: "x".repeat(128) }).success).toBe(
      true,
    );
    expect(JoinOptionsSchema.safeParse({ playerId: id, seatSecret: "x".repeat(129) }).success).toBe(
      false,
    );
  });

  it("accepts a bounded joinData map of string, number and boolean values", () => {
    const id = "a".repeat(8);
    const joinData = { invite: "abc", seats: 4, vip: true };
    expect(JoinOptionsSchema.parse({ playerId: id, joinData })).toEqual({ playerId: id, joinData });
  });

  it("bounds joinData by key count, key length and string value length", () => {
    const id = "a".repeat(8);
    const parse = (joinData: Record<string, unknown>) =>
      JoinOptionsSchema.safeParse({ playerId: id, joinData }).success;
    const keys = (count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_, i) => [`key${i}`, i]));
    expect(parse(keys(JOIN_DATA_MAX_KEYS))).toBe(true);
    expect(parse(keys(JOIN_DATA_MAX_KEYS + 1))).toBe(false);
    expect(parse({ ["k".repeat(JOIN_DATA_KEY_MAX_LENGTH)]: 1 })).toBe(true);
    expect(parse({ ["k".repeat(JOIN_DATA_KEY_MAX_LENGTH + 1)]: 1 })).toBe(false);
    expect(parse({ long: "v".repeat(JOIN_DATA_VALUE_MAX_LENGTH) })).toBe(true);
    expect(parse({ long: "v".repeat(JOIN_DATA_VALUE_MAX_LENGTH + 1) })).toBe(false);
    expect(parse({ object: {} })).toBe(false);
    expect(parse({ array: [1] })).toBe(false);
  });
});

describe("FRAMEWORK_OPTION_KEYS", () => {
  it("covers exactly the keys of JoinOptionsSchema and RoomOptionsSchema", () => {
    const expected = new Set([
      ...Object.keys(JoinOptionsSchema.shape),
      ...Object.keys(RoomOptionsSchema.shape),
    ]);
    expect(new Set(FRAMEWORK_OPTION_KEYS)).toEqual(expected);
  });

  it("has no duplicates", () => {
    expect(new Set(FRAMEWORK_OPTION_KEYS).size).toBe(FRAMEWORK_OPTION_KEYS.length);
  });
});

describe("isServerError", () => {
  it("accepts a code and message, with or without an action", () => {
    expect(isServerError({ code: "WRONG_PHASE", message: "no" })).toBe(true);
    expect(isServerError({ code: "KICKED", message: "bye", action: "X" })).toBe(true);
    expect(isServerError({ code: "RATE_LIMITED", message: "slow down" })).toBe(true);
  });
  it("rejects anything else", () => {
    for (const bad of [
      null,
      "x",
      {},
      { code: "WRONG_PHASE" },
      { code: "NOPE", message: "m" },
      { code: 4, message: "m" },
      { code: "WRONG_PHASE", message: 4 },
      { code: "WRONG_PHASE", message: "m", action: 4 },
    ]) {
      expect(isServerError(bad)).toBe(false);
    }
  });
});

describe("isActionResult", () => {
  it("accepts both outcomes", () => {
    expect(isActionResult({ ok: true })).toBe(true);
    expect(isActionResult({ ok: false, error: { code: "INTERNAL", message: "m" } })).toBe(true);
  });
  it("rejects anything else", () => {
    for (const bad of [null, 1, {}, { ok: "yes" }, { ok: false }, { ok: false, error: {} }]) {
      expect(isActionResult(bad)).toBe(false);
    }
  });
});

describe("ResolveCodeResponseSchema", () => {
  it("is a room id or an error message", () => {
    expect(ResolveCodeResponseSchema.parse({ roomId: "r1" })).toEqual({ roomId: "r1" });
    expect(ResolveCodeResponseSchema.parse({ error: "nope" })).toEqual({ error: "nope" });
    expect(ResolveCodeResponseSchema.safeParse({ other: 1 }).success).toBe(false);
  });
});
