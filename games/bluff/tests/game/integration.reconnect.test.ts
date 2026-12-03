// @vitest-environment node
import { type TestServer, waitUntil } from "@openparty/server/testing";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { PHASE } from "../../src/phaseNames.js";
import {
  bootBluff,
  ownEntry,
  ROOM,
  type Seated,
  seatAll,
  serverState,
} from "./integrationSupport.js";

const RECONNECT_MS = 1000;
let t: TestServer;
beforeAll(async () => {
  t = await bootBluff(RECONNECT_MS);
});
afterEach(() => t.cleanup());
afterAll(() => t.shutdown());

const ROOM_OPTIONS = { rounds: 1, revealSeconds: 1, writingSeconds: 10, votingSeconds: 10 };

describe("reconnection on a real server", () => {
  it("keeps a dropped player's vote and option when their socket returns during Voting", async () => {
    const room = await t.createRoom(ROOM, ROOM_OPTIONS);
    const players = await seatAll(t, room, 3);
    const state = serverState(room);
    await waitUntil(() => state.phase === PHASE.Writing, "writing");
    for (const p of players) p.act("SUBMIT_FAKE", { text: `fake ${p.n}` });
    await waitUntil(() => state.phase === PHASE.Voting, "voting");

    const p2 = players[1] as Seated;
    await waitUntil(() => (ownEntry(p2)?.myOptionId ?? "") !== "", "own option dealt");
    const ownOptionId = ownEntry(p2)?.myOptionId as string;
    const truthOption = state.choices.find(
      (c) => c.text !== "fake 1" && c.text !== "fake 2" && c.text !== "fake 3",
    );
    expect(truthOption).toBeDefined();
    p2.act("CAST_VOTE", { optionId: truthOption?.id as string });
    await waitUntil(() => state.votesCast === 1, "vote counted");

    const token = p2.client.reconnectionToken;
    await p2.client.leave(false);
    await waitUntil(() => state.players.get(p2.playerId)?.isConnected === false, "marked away");
    // The dropped player is not departed: the game keeps going, and their vote stays on the board.
    expect(state.phase).toBe(PHASE.Voting);
    expect(state.votesExpected).toBe(2);

    const back = await t.sdk.reconnect(token);
    await waitUntil(() => state.players.get(p2.playerId)?.isConnected === true, "marked back");
    await waitUntil(
      () => back.state.mine?.get(p2.playerId)?.myVote === (truthOption?.id as string),
      "vote restored",
    );
    const restored = back.state.mine?.get(p2.playerId);
    expect(restored?.myVote).toBe(truthOption?.id);
    expect(restored?.myOptionId).toBe(ownOptionId);
  }, 30_000);

  it("keeps a dropped player's fake on the board when they drop during Writing (#341)", async () => {
    const room = await t.createRoom(ROOM, ROOM_OPTIONS);
    const players = await seatAll(t, room, 3);
    const state = serverState(room);
    await waitUntil(() => state.phase === PHASE.Writing, "writing");

    const p2 = players[1] as Seated;
    p2.act("SUBMIT_FAKE", { text: "the dropped fake" });
    await waitUntil(() => state.progress.get(p2.playerId) === true, "fake stored");

    await p2.client.leave(false);
    await waitUntil(() => state.players.get(p2.playerId)?.isConnected === false, "marked away");

    const p1 = players[0] as Seated;
    const p3 = players[2] as Seated;
    p1.act("SUBMIT_FAKE", { text: "fake 1" });
    p3.act("SUBMIT_FAKE", { text: "fake 3" });

    await waitUntil(() => state.phase === PHASE.Voting, "voting");
    const texts = state.choices.map((c) => c.text);
    expect(texts).toContain("the dropped fake");
    // The dropped player is still seated and never departed.
    expect(state.players.has(p2.playerId)).toBe(true);
  }, 30_000);

  it("lets the host play again and starts a second game clean", async () => {
    const room = await t.createRoom(ROOM, ROOM_OPTIONS);
    const players = await seatAll(t, room, 3);
    const state = serverState(room);
    await waitUntil(() => state.phase === PHASE.Writing, "writing");
    for (const p of players) p.act("SUBMIT_FAKE", { text: `fake ${p.n}` });
    await waitUntil(() => state.phase === PHASE.Voting, "voting");

    const p1 = players[0] as Seated;
    const p2 = players[1] as Seated;
    const p3 = players[2] as Seated;
    const truth = state.choices.find(
      (c) => c.text !== "fake 1" && c.text !== "fake 2" && c.text !== "fake 3",
    );
    const fakeP2 = state.choices.find((c) => c.text === "fake 2");
    if (truth === undefined || fakeP2 === undefined)
      throw new Error("expected truth and a fake 2 option");
    p1.act("CAST_VOTE", { optionId: truth.id });
    p2.act("CAST_VOTE", { optionId: truth.id });
    p3.act("CAST_VOTE", { optionId: fakeP2.id });
    await waitUntil(() => state.phase === PHASE.Results, "results", 30_000);

    // The final round settled: p2 leads alone, so no sudden death is needed.
    const scores = [...state.scoreboard].map((row) => [row.playerId, row.score]);
    expect(scores.every(([, score]) => score !== undefined)).toBe(true);
    const top = Math.max(...state.scoreboard.map((row) => row.score));
    const leaders = state.scoreboard.filter((row) => row.score === top);
    expect(leaders).toHaveLength(1);

    p1.act("PLAY_AGAIN");
    await waitUntil(() => state.phase === "Lobby", "back in the lobby");
    expect(state.roundNumber).toBe(0);
    expect(state.totalRounds).toBe(1);
    expect(state.scoreboard).toHaveLength(0);
    expect(state.awards).toHaveLength(0);
    expect(state.bestFake).toHaveLength(0);
    expect(state.results).toHaveLength(0);
    expect(state.rejectedTexts).toBe(0);
    expect(state.suddenDeath).toBe(false);

    p1.act("START_GAME");
    await waitUntil(() => state.phase === PHASE.Writing, "second game");
    expect(state.roundNumber).toBe(1);
    expect(state.promptText.length).toBeGreaterThan(0);
    expect(state.choices).toHaveLength(0);
    expect(state.mine.size).toBe(0);
  }, 40_000);
});
