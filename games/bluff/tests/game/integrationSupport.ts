// @vitest-environment node
import type { Room } from "@colyseus/core";
import { BotPlayer } from "@openparty/bots";
import {
  bootTestServer,
  joinPlayer,
  stateOf,
  type TestPlayer,
  type TestServer,
  waitUntil,
} from "@openparty/server/testing";
import { bluffBot } from "../../bots/bluffBot.js";
import { promptsFromArray } from "../../src/content/PromptRepository.js";
import { createBluffGame } from "../../src/game.js";
import { META } from "../../src/meta.js";
import { BLUFF_PUBLIC_FIELDS, BluffState } from "../../src/state.js";
import { FIXTURE_PROMPTS } from "./support.js";

export const ROOM = META.roomName;

/** Deterministic random source (mulberry32): keeps the bots' draws stable across runs. */
const mulberry32 = (seed: number): (() => number) => {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export type Seated = TestPlayer<BluffState>;

/** Reads a player's own `mine` view entry as a real UI would. */
export const ownEntry = (player: Seated): { myOptionId: string; myVote: string } | undefined =>
  player.client.state.mine?.get(player.playerId);

/** The bluff game on a real server, with the fixture prompt pack and no content directory. */
export const bootBluff = (reconnectMs = 1000): Promise<TestServer> =>
  bootTestServer({
    reconnectMs,
    games: [
      {
        roomName: ROOM,
        definition: createBluffGame({ prompts: promptsFromArray(FIXTURE_PROMPTS) }),
        stateClass: BluffState,
        publicFields: BLUFF_PUBLIC_FIELDS,
      },
    ],
  });

export const serverState = (room: Room): BluffState => stateOf(room, BluffState);

/** Joins and names one player (the default name is "P<n>"). */
async function seat(t: TestServer, room: Room, n: number, name?: string): Promise<Seated> {
  const who = await joinPlayer(t, room, n, BluffState);
  who.setName(name);
  return who;
}

/** Joins and names `count` players; the first (host) starts the game unless `start` is false. */
export const seatAll = async (
  t: TestServer,
  room: Room,
  count: number,
  start = true,
): Promise<Seated[]> => {
  const players: Seated[] = [];
  for (let n = 1; n <= count; ++n) players.push(await seat(t, room, n));
  const state = serverState(room);
  await waitUntil(
    () => players.every((p) => state.players.get(p.playerId)?.isReady === true),
    "everyone named",
  );
  if (start) players[0]?.act("START_GAME");
  return players;
};

export interface BotSeat {
  client: Seated;
  bot: BotPlayer<BluffState>;
}

/**
 * Joins and names `count` players, then wraps each real client in a `BotPlayer` driven by the
 * game's own bot brain (`bluffBot`). Delays are near-zero so a scripted game stays fast; the
 * caller starts the game (the room's own host bot is not used).
 */
export async function seatBots(
  t: TestServer,
  room: Room,
  count: number,
  names: readonly string[] = ["Ann", "Ben", "Cid"],
  seeds: readonly number[] = [1, 4, 7],
): Promise<BotSeat[]> {
  const clients: Seated[] = [];
  for (let n = 1; n <= count; ++n) {
    clients.push(await seat(t, room, n, names[(n - 1) % names.length]));
  }
  const state = serverState(room);
  await waitUntil(
    () => clients.every((client) => state.players.get(client.playerId)?.isReady === true),
    "bots named",
  );
  const seats: BotSeat[] = [];
  for (const [index, client] of clients.entries()) {
    const bot = new BotPlayer(
      client.client,
      client.playerId,
      names[index % names.length] ?? "Bot",
      bluffBot({ rng: mulberry32(seeds[index % seeds.length] ?? 1) }),
      { thinkMs: [0, 5], reactMs: [0, 5] },
    );
    seats.push({ client, bot });
  }
  return seats;
}
