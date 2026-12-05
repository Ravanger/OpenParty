// @vitest-environment node
import { type TestServer, waitUntil } from "@openparty/server/testing";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { PHASE } from "../../src/phaseNames.js";
import { bootBluff, ROOM, seatBots, serverState } from "./integrationSupport.js";

let t: TestServer;
beforeAll(async () => {
  t = await bootBluff();
});
afterEach(() => t.cleanup());
afterAll(() => t.shutdown());

describe("a three-player game with BluffBots on a real server", () => {
  it("plays Writing -> Voting -> Reveal -> Results with real clients and the filter on", async () => {
    const room = await t.createRoom(ROOM, {
      rounds: 1,
      revealSeconds: 1,
      writingSeconds: 10,
      votingSeconds: 10,
    });
    const bots = await seatBots(t, room, 3);
    const state = serverState(room);

    // Watch the first bot's client learn every phase through the wire.
    const sequence: string[] = [];
    const watchPhase = (): void => {
      const phase = first?.client.client.state.phase;
      if (phase && sequence[sequence.length - 1] !== phase) sequence.push(phase);
    };
    const first = bots[0];
    if (first === undefined) throw new Error("expected a first bot");
    first.client.client.onStateChange(watchPhase);

    // The room leaves the lobby only when the host presses Start.
    expect(state.phase).toBe("Lobby");
    bots[0]?.client.act("START_GAME");

    // Every bot submits a fake and the room runs Writing -> Voting -> Reveal -> Results.
    await waitUntil(
      () => first.client.client.state.phase === PHASE.Results,
      "results on the first client",
      30_000,
    );
    first.client.client.onStateChange.remove(watchPhase);
    expect(state.roundNumber).toBe(1);
    expect(state.promptText.length).toBeGreaterThan(0);
    expect(sequence.slice(-4)).toEqual([PHASE.Writing, PHASE.Voting, PHASE.Reveal, PHASE.Results]);

    // The filter was on the whole time (default moderate level) and nothing bots wrote was refused.
    expect(state.rejectedTexts).toBe(0);
    expect(JSON.parse(state.options).filterLevel).toBe("moderate");
    expect(state.scoreboard).toHaveLength(3);
    expect(state.results.length).toBeGreaterThan(0);

    // Every client saw the same final state.
    for (const { client } of bots) {
      await waitUntil(
        () => client.client.state.phase === PHASE.Results,
        `results of bot ${client.n}`,
      );
      expect(client.client.state.scoreboard.length).toBe(3);
      expect(client.errors).toHaveLength(0);
    }
  }, 40_000);
});
