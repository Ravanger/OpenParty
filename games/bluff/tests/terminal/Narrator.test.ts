import { LOBBY_PHASE } from "@openparty/shared";
import { describe, expect, it } from "vitest";
import { PHASE } from "../../src/phaseNames.js";
import {
  Award,
  BestFake,
  BluffState,
  type BluffState as GameState,
  RevealEntry,
  ScoreEntry,
} from "../../src/state.js";
import { bluffCommentator, Narrator } from "../../terminal/Narrator.js";
import { choice } from "./support.js";

const OPTIONS_X2 = JSON.stringify({ finalRoundMultiplier: 2 });

const revealEntry = (over: Partial<RevealEntry> = {}): RevealEntry =>
  Object.assign(new RevealEntry(), {
    playerId: "p1",
    name: "Ann",
    roundPoints: 2,
    fooledCount: 1,
    guessedTruth: false,
    perfectBluff: false,
    ...over,
  });

const scoreRow = (over: Partial<ScoreEntry> = {}): ScoreEntry =>
  Object.assign(new ScoreEntry(), {
    playerId: "p1",
    name: "Ann",
    score: 7,
    hasLeft: false,
    ...over,
  });

const award = (over: { title?: string; detail?: string; winnerNames?: string[] } = {}): Award => {
  const a = new Award();
  a.id = "master-bluffer";
  a.title = over.title ?? "Master Bluffer";
  a.detail = over.detail ?? "3 votes received";
  for (const name of over.winnerNames ?? ["Ann"]) a.winnerNames.push(name);
  return a;
};

const bestFake = (over: Partial<BestFake> = {}): BestFake =>
  Object.assign(new BestFake(), {
    text: "Canberra",
    authorId: "p1",
    authorName: "Ann",
    promptText: "What is the capital of Australia?",
    votes: 3,
    ...over,
  });

const writingState = (over: Record<string, unknown> = {}): GameState => {
  const state = new BluffState();
  state.phase = PHASE.Writing;
  state.promptText = "Why?";
  state.roundNumber = 1;
  state.totalRounds = 3;
  Object.assign(state, over);
  return state;
};

describe("bluffCommentator", () => {
  it("narrates and reports discrepancies from the same run", () => {
    const commentator = bluffCommentator();
    const state = new BluffState();
    state.phase = PHASE.Results;
    state.roundNumber = 1;
    expect(commentator.narrate(state)).toEqual(["Final"]);
    expect(commentator.problems?.(state)).toEqual(["The scoreboard is empty"]);
  });
});

describe("Narrator", () => {
  it("prints nothing outside the game phases", () => {
    expect(new Narrator().update(new BluffState())).toEqual([]);
  });

  it("prints the round header and the writing line once per round", () => {
    const narrator = new Narrator();
    const state = writingState();
    expect(narrator.update(state)).toEqual(["=== Round 1 of 3 ===", "Writing — Why?"]);
    expect(narrator.update(state)).toEqual([]);
    state.roundNumber = 2;
    expect(narrator.update(state)).toEqual(["=== Round 2 of 3 ===", "Writing — Why?"]);
  });

  it("marks the final round with the x2 multiplier read from state.options, never elsewhere", () => {
    const final = writingState({ options: OPTIONS_X2, roundNumber: 3 });
    expect(new Narrator().update(final)).toEqual(["=== Round 3 of 3 x2 ===", "Writing — Why?"]);
    const earlier = writingState({ options: OPTIONS_X2, roundNumber: 2 });
    expect(new Narrator().update(earlier)).toEqual(["=== Round 2 of 3 ===", "Writing — Why?"]);
    const sudden = writingState({ options: OPTIONS_X2, roundNumber: 4, suddenDeath: true });
    expect(new Narrator().update(sudden)).toEqual([
      "=== Round 4 of 3 ===",
      "=== SUDDEN DEATH ===",
      "Writing — Why?",
    ]);
    const multiplierOne = writingState({
      options: JSON.stringify({ finalRoundMultiplier: 1 }),
      roundNumber: 3,
    });
    expect(new Narrator().update(multiplierOne)).toEqual([
      "=== Round 3 of 3 ===",
      "Writing — Why?",
    ]);
    const badJson = writingState({ options: "not json", roundNumber: 3 });
    expect(new Narrator().update(badJson)).toEqual(["=== Round 3 of 3 x2 ===", "Writing — Why?"]);
    const outOfRange = writingState({
      options: JSON.stringify({ finalRoundMultiplier: 99 }),
      roundNumber: 3,
    });
    expect(new Narrator().update(outOfRange)).toEqual([
      "=== Round 3 of 3 x2 ===",
      "Writing — Why?",
    ]);
  });

  it("prints the sudden-death line only when the flag is set", () => {
    const on = writingState({ suddenDeath: true });
    expect(new Narrator().update(on)).toEqual([
      "=== Round 1 of 3 ===",
      "=== SUDDEN DEATH ===",
      "Writing — Why?",
    ]);
    const off = writingState();
    expect(new Narrator().update(off)).toEqual(["=== Round 1 of 3 ===", "Writing — Why?"]);
  });

  it("prints the voting line once per round", () => {
    const narrator = new Narrator();
    const state = new BluffState();
    state.phase = PHASE.Voting;
    state.roundNumber = 1;
    expect(narrator.update(state)).toEqual(["Vote on the real answer"]);
    expect(narrator.update(state)).toEqual([]);
    state.roundNumber = 2;
    expect(narrator.update(state)).toEqual(["Vote on the real answer"]);
  });

  it("names the truth, each player's points and the perfect-bluff tag on reveal", () => {
    const narrator = new Narrator();
    const state = new BluffState();
    state.phase = PHASE.Reveal;
    state.roundNumber = 1;
    state.choices.push(choice("c1", "Canberra"));
    state.truthRevealedId = "c1";
    state.results.push(
      revealEntry({ playerId: "p1", name: "Ann", roundPoints: 2, perfectBluff: true }),
      revealEntry({ playerId: "p2", name: "Bob", roundPoints: 1, fooledCount: 1 }),
    );
    expect(narrator.update(state)).toEqual([
      "The truth was: Canberra",
      "  Ann: 2 points — perfect bluff",
      "  Bob: 1 point",
    ]);
    expect(narrator.update(state)).toEqual([]);
  });

  it("prints a placeholder when the truth option is missing", () => {
    const state = new BluffState();
    state.phase = PHASE.Reveal;
    state.roundNumber = 1;
    state.truthRevealedId = "gone";
    expect(new Narrator().update(state)).toEqual(["The truth was: ?"]);
  });

  it("prints the leader and the awards and the best fake in results, or nothing when they are absent", () => {
    const state = new BluffState();
    state.phase = PHASE.Results;
    state.roundNumber = 1;
    state.scoreboard.push(scoreRow({ playerId: "p1", name: "Ann", score: 7 }));
    state.awards.push(award());
    state.bestFake.push(bestFake());
    expect(new Narrator().update(state)).toEqual([
      "Final — Ann leads with 7",
      "  Master Bluffer: Ann (3 votes received)",
      '  Fake of the game: "Canberra" by Ann for "What is the capital of Australia?" (3 votes)',
    ]);
    const empty = new BluffState();
    empty.phase = PHASE.Results;
    empty.roundNumber = 1;
    expect(new Narrator().update(empty)).toEqual(["Final"]);
  });

  it("shares an award across every winner and reports a single vote", () => {
    const state = new BluffState();
    state.phase = PHASE.Results;
    state.roundNumber = 1;
    state.scoreboard.push(scoreRow());
    state.awards.push(
      award({ title: "Bloodhound", winnerNames: ["Ann", "Bob"], detail: "2 truths found" }),
    );
    state.bestFake.push(bestFake({ votes: 1 }));
    const narrator = new Narrator();
    expect(narrator.update(state)).toEqual([
      "Final — Ann leads with 7",
      "  Bloodhound: Ann & Bob (2 truths found)",
      '  Fake of the game: "Canberra" by Ann for "What is the capital of Australia?" (1 vote)',
    ]);
    expect(narrator.update(state)).toEqual([]);
  });

  it("resets when the room returns to the lobby", () => {
    const narrator = new Narrator();
    const state = writingState();
    expect(narrator.update(state)).not.toEqual([]);
    state.phase = LOBBY_PHASE;
    expect(narrator.update(state)).toEqual([]);
    expect(narrator.update(state)).toEqual([]);
    expect(narrator.update(writingState())).toEqual(["=== Round 1 of 3 ===", "Writing — Why?"]);
  });

  describe("discrepancies", () => {
    const revealState = (): GameState => {
      const state = new BluffState();
      state.phase = PHASE.Reveal;
      state.roundNumber = 1;
      state.choices.push(choice("c1", "Canberra"));
      state.truthRevealedId = "c1";
      state.results.push(revealEntry({ playerId: "p1", name: "Ann", roundPoints: 2 }));
      return state;
    };

    it("is clear when every score is the sum of the reveals", () => {
      const narrator = new Narrator();
      const state = revealState();
      narrator.update(state);
      state.scoreboard.push(scoreRow({ playerId: "p1", name: "Ann", score: 2 }));
      state.scoreboard.push(scoreRow({ playerId: "p2", name: "Bob", score: 0 }));
      expect(narrator.discrepancies(state)).toEqual([]);
    });

    it("names the player whose score differs", () => {
      const narrator = new Narrator();
      const state = revealState();
      narrator.update(state);
      state.scoreboard.push(scoreRow({ playerId: "p1", name: "Ann", score: 5 }));
      expect(narrator.discrepancies(state)).toEqual([
        "Ann: scoreboard says 5, the reveals add up to 2",
      ]);
    });

    it("fails an empty scoreboard", () => {
      expect(new Narrator().discrepancies(new BluffState())).toEqual(["The scoreboard is empty"]);
    });

    it("accumulates points across rounds", () => {
      const narrator = new Narrator();
      const state = revealState();
      narrator.update(state);
      state.roundNumber = 2;
      state.results.clear();
      state.results.push(revealEntry({ playerId: "p1", name: "Ann", roundPoints: 1 }));
      narrator.update(state);
      state.scoreboard.push(scoreRow({ playerId: "p1", name: "Ann", score: 3 }));
      expect(narrator.discrepancies(state)).toEqual([]);
    });
  });
});
