/**
 * Longest player name `SET_NAME` accepts, after trimming, counted in Unicode code points (one
 * emoji is one character). The web client (`NameField`) and the terminal count the same way.
 */
export const NAME_MAX_LENGTH = 20;

/** Most playerIds the `seats` room option may list; a room also rejects more than its game's `maxPlayers`. */
export const MAX_SEATS = 64;

/** Longest `JSON.stringify` of a room's options, checked at room creation and in `SET_OPTIONS`. */
export const MAX_OPTIONS_JSON_LENGTH = 4096;

/** Most top-level keys an action envelope may carry (including `type`); more is `INVALID_ACTION`. */
export const MAX_ENVELOPE_KEYS = 32;

/** Most keys a client may send in one join's `joinData` map. */
export const JOIN_DATA_MAX_KEYS = 8;

/** Longest key in a join's `joinData` map. */
export const JOIN_DATA_KEY_MAX_LENGTH = 32;

/** Longest string value in a join's `joinData` map; number and boolean values are unbounded. */
export const JOIN_DATA_VALUE_MAX_LENGTH = 256;

/** How many letters a room code has by default; online mode opts into more via `roomCodeLength`. */
export const ROOM_CODE_LENGTH = 4;

/** Longest room code the format accepts; `RoomCodeSchema` takes the range `ROOM_CODE_LENGTH`..`ROOM_CODE_MAX_LENGTH`. */
export const ROOM_CODE_MAX_LENGTH = 8;

/** The alphabet room codes are drawn from. */
export const ROOM_CODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

const NON_ROOM_CODE_CHARACTERS = new RegExp(`[^${ROOM_CODE_ALPHABET}]`, "g");

/** Uppercases `raw`, keeps only room-code characters and cuts to the longest accepted code. */
export function sanitizeRoomCode(raw: string): string {
  return raw.toUpperCase().replace(NON_ROOM_CODE_CHARACTERS, "").slice(0, ROOM_CODE_MAX_LENGTH);
}
