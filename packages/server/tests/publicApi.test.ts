import { describe, expect, it } from "vitest";
import * as api from "../src/index.js";

describe("public API", () => {
  it("exports the game server surface", () => {
    expect(Object.keys(api).sort()).toEqual([
      "BaseGameState",
      "DEFAULT_ACTION_BUCKET",
      "DEFAULT_AUDIENCE_SLOTS",
      "DEFAULT_EMPTY_ROOM_GRACE_MS",
      "DEFAULT_EXPORT_REPLAY_BUCKET",
      "DEFAULT_JOIN_BUCKET",
      "DEFAULT_MAX_PAYLOAD_BYTES",
      "DEFAULT_MAX_REPLAY_TRANSITIONS",
      "DEFAULT_MAX_ROOMS",
      "DEFAULT_MAX_ROOMS_PER_ADDRESS",
      "DEFAULT_RECONNECT_MS",
      "DEFAULT_RESOLVE_CODE_BUCKET",
      "DEFAULT_SET_NAME_BUCKET",
      "GameRoom",
      "PlayerSchema",
      "RateLimiter",
      "RoomCodeService",
      "createApiHandler",
      "createGameServer",
      "createResolveCodeThrottle",
      "jsonLineLogger",
      "serveStaticFile",
    ]);
  });
});
