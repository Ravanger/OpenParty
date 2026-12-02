import { describe, expect, it } from "vitest";
import { FOOL_POINTS, GUESS_POINTS } from "../../src/options.js";
import { settleRound } from "../../src/scoring.js";
import { RevealEntry } from "../../src/state.js";

const T = "truth";
const F1 = "fake-1";
const F2 = "fake-2";

describe("settleRound", () => {
  it("awards nothing without votes", () => {
    expect(settleRound(new Map(), T, new Map([[F1, "p1"]]))).toEqual([]);
  });

  it("awards the truth guesser only", () => {
    expect(settleRound(new Map([["p1", T]]), T, new Map())).toEqual([
      {
        playerId: "p1",
        points: GUESS_POINTS,
        fooledCount: 0,
        guessedTruth: true,
        perfectBluff: false,
      },
    ]);
  });

  it("awards a fake's author per vote and not the wrong voter", () => {
    expect(settleRound(new Map([["p1", F2]]), T, new Map([[F2, "p2"]]))).toEqual([
      {
        playerId: "p2",
        points: FOOL_POINTS,
        fooledCount: 1,
        guessedTruth: false,
        perfectBluff: false,
      },
    ]);
  });

  it("combines guessing and fooling into one entry", () => {
    const votes = new Map([
      ["p1", T],
      ["p2", F1],
      ["p3", F1],
    ]);
    expect(settleRound(votes, T, new Map([[F1, "p1"]]))).toEqual([
      {
        playerId: "p1",
        points: GUESS_POINTS + 2 * FOOL_POINTS,
        fooledCount: 2,
        guessedTruth: true,
        perfectBluff: false,
      },
    ]);
  });

  it("lists entries in first-encounter order", () => {
    const votes = new Map([
      ["p1", F2],
      ["p2", T],
    ]);
    const awards = settleRound(votes, T, new Map([[F2, "p3"]]));
    expect(awards.map((a) => a.playerId)).toEqual(["p3", "p2"]);
  });

  it("ignores votes for options with no known author other than the truth", () => {
    expect(settleRound(new Map([["p1", "orphan"]]), T, new Map())).toEqual([]);
  });
});

describe("settleRound — final round multiplier", () => {
  const votes = new Map([
    ["p1", T],
    ["p2", F1],
    ["p3", F1],
    ["p4", F1],
  ]);
  const author = new Map([[F1, "p1"]]);

  it("doubles every award in the final round", () => {
    const awards = settleRound(votes, T, author, {
      roundNumber: 3,
      totalRounds: 3,
      finalRoundMultiplier: 2,
    });
    expect(awards).toEqual([
      { playerId: "p1", points: 10, fooledCount: 3, guessedTruth: true, perfectBluff: true },
    ]);
  });

  it("leaves earlier rounds alone", () => {
    const awards = settleRound(votes, T, author, {
      roundNumber: 2,
      totalRounds: 3,
      finalRoundMultiplier: 2,
    });
    expect(awards).toEqual([
      { playerId: "p1", points: 5, fooledCount: 3, guessedTruth: true, perfectBluff: true },
    ]);
  });

  it("leaves the sudden-death round alone", () => {
    const awards = settleRound(votes, T, author, {
      roundNumber: 4,
      totalRounds: 3,
      finalRoundMultiplier: 2,
    });
    expect(awards).toEqual([
      { playerId: "p1", points: 5, fooledCount: 3, guessedTruth: true, perfectBluff: true },
    ]);
  });

  it("changes nothing when the multiplier is 1", () => {
    const awards = settleRound(votes, T, author, {
      roundNumber: 3,
      totalRounds: 3,
      finalRoundMultiplier: 1,
    });
    expect(awards).toEqual([
      { playerId: "p1", points: 5, fooledCount: 3, guessedTruth: true, perfectBluff: true },
    ]);
  });

  it("doubles the perfect-bluff bonus too", () => {
    const awards = settleRound(votes, T, author, {
      roundNumber: 3,
      totalRounds: 3,
      finalRoundMultiplier: 2,
      perfectBluffBonus: 2,
    });
    expect(awards).toEqual([
      { playerId: "p1", points: 14, fooledCount: 3, guessedTruth: true, perfectBluff: true },
    ]);
  });
});

describe("settleRound — perfect bluff", () => {
  it("adds the bonus when every eligible voter picks the fake", () => {
    const votes = new Map([
      ["p1", T],
      ["p2", F1],
      ["p3", F1],
      ["p4", F1],
    ]);
    const awards = settleRound(votes, T, new Map([[F1, "p1"]]), { perfectBluffBonus: 2 });
    expect(awards).toEqual([
      { playerId: "p1", points: 7, fooledCount: 3, guessedTruth: true, perfectBluff: true },
    ]);
  });

  it("gives no bonus with fewer than three eligible voters", () => {
    // Four seats, but p4 never voted: only p2 and p3 are eligible, so no bonus.
    const votes = new Map([
      ["p1", T],
      ["p2", F1],
      ["p3", F1],
    ]);
    const awards = settleRound(votes, T, new Map([[F1, "p1"]]), { perfectBluffBonus: 2 });
    expect(awards).toEqual([
      { playerId: "p1", points: 4, fooledCount: 2, guessedTruth: true, perfectBluff: false },
    ]);
  });

  it("gives no bonus in a three-player room (only two eligible voters)", () => {
    // The author cannot vote for their own fake, so a 3-player round has at most two eligible voters.
    const votes = new Map([
      ["p1", T],
      ["p2", F1],
      ["p3", F1],
    ]);
    const awards = settleRound(votes, T, new Map([[F1, "p1"]]), { perfectBluffBonus: 2 });
    expect(awards).toEqual([
      { playerId: "p1", points: 4, fooledCount: 2, guessedTruth: true, perfectBluff: false },
    ]);
  });

  it("flags a perfect bluff even when the bonus option is 0", () => {
    const votes = new Map([
      ["p1", T],
      ["p2", F1],
      ["p3", F1],
      ["p4", F1],
    ]);
    const awards = settleRound(votes, T, new Map([[F1, "p1"]]), { perfectBluffBonus: 0 });
    expect(awards).toEqual([
      { playerId: "p1", points: 5, fooledCount: 3, guessedTruth: true, perfectBluff: true },
    ]);
  });

  it("excludes the author from the eligible set", () => {
    // p1 authored the fake and voted for the truth; p2, p3, p4 picked p1's fake —
    // three eligible voters, unanimous, so the bonus applies even though the author is excluded.
    const votes = new Map([
      ["p1", T],
      ["p2", F1],
      ["p3", F1],
      ["p4", F1],
    ]);
    const awards = settleRound(votes, T, new Map([[F1, "p1"]]), { perfectBluffBonus: 2 });
    expect(awards).toEqual([
      { playerId: "p1", points: 7, fooledCount: 3, guessedTruth: true, perfectBluff: true },
    ]);
  });

  it("does not award a bonus to a fake nobody except the author voted for", () => {
    // Only the author's own option and the truth are on the board; the author never picked it.
    const votes = new Map([["p1", T]]);
    const awards = settleRound(votes, T, new Map([[F1, "p1"]]), { perfectBluffBonus: 2 });
    expect(awards).toEqual([
      {
        playerId: "p1",
        points: GUESS_POINTS,
        fooledCount: 0,
        guessedTruth: true,
        perfectBluff: false,
      },
    ]);
  });

  it("gives the truth guesser whose fake fools players one entry carrying both", () => {
    const votes = new Map([
      ["p1", T],
      ["p2", F1],
      ["p3", F1],
    ]);
    const awards = settleRound(votes, T, new Map([[F1, "p1"]]), {});
    expect(awards).toEqual([
      {
        playerId: "p1",
        points: GUESS_POINTS + 2 * FOOL_POINTS,
        fooledCount: 2,
        guessedTruth: true,
        perfectBluff: false,
      },
    ]);
  });
});

describe("RevealEntry", () => {
  it("carries the perfectBluff flag", () => {
    const entry = Object.assign(new RevealEntry(), { playerId: "p1", perfectBluff: true });
    expect(entry.perfectBluff).toBe(true);
    const defaults = new RevealEntry();
    expect(defaults.perfectBluff).toBe(false);
  });
});
