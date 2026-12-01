import { describe, expect, it } from "vitest";
import { needsSuddenDeath } from "../../src/tieBreaker.js";
import { Table } from "./support.js";

const indexOf = (t: Table, text: string): number =>
  t.state.choices.findIndex((o) => o.text === text);

/** The index of the option carrying the current prompt's truth. */
const truthIndex = (t: Table): number =>
  t.state.choices.findIndex((o) => o.id === t.priv.truthOptionId);

/** The two rounds that tie p3 and p4 at the top (round 2 is the final regular round). */
const tiedAtTop = (t: Table): void => {
  t.submitFake("p1", "Sydney");
  t.submitFake("p2", "Perth");
  t.submitFake("p3", "Brisbane");
  t.submitFake("p4", "Adelaide");
  t.voteFor("p1", indexOf(t, "Perth"));
  t.voteFor("p2", indexOf(t, "Sydney"));
  t.voteFor("p3", truthIndex(t));
  t.voteFor("p4", truthIndex(t));
};

/** Submits the four fakes of the round in progress. */
const submitAll = (t: Table, fakes: readonly [string, string, string, string]): void => {
  t.submitFake("p1", fakes[0]);
  t.submitFake("p2", fakes[1]);
  t.submitFake("p3", fakes[2]);
  t.submitFake("p4", fakes[3]);
};

describe("needsSuddenDeath", () => {
  const tiedRows = [
    { playerId: "p1", score: 4, hasLeft: false },
    { playerId: "p2", score: 4, hasLeft: false },
    { playerId: "p3", score: 1, hasLeft: false },
  ];

  it("is true when the seated leaders tie at the final round", () => {
    expect(needsSuddenDeath(tiedRows, 1, 1, false)).toBe(true);
  });

  it("is false with a clear leader", () => {
    const rows = [
      { playerId: "p1", score: 5, hasLeft: false },
      { playerId: "p2", score: 4, hasLeft: false },
    ];
    expect(needsSuddenDeath(rows, 1, 1, false)).toBe(false);
  });

  it("is false on earlier rounds", () => {
    expect(needsSuddenDeath(tiedRows, 1, 2, false)).toBe(false);
  });

  it("is false once a sudden-death round was played", () => {
    expect(needsSuddenDeath(tiedRows, 1, 1, true)).toBe(false);
  });

  it("ignores leavers when picking the contenders", () => {
    const rows = [
      { playerId: "p1", score: 4, hasLeft: false },
      { playerId: "p2", score: 4, hasLeft: false },
      { playerId: "p3", score: 99, hasLeft: true },
    ];
    expect(needsSuddenDeath(rows, 1, 1, false)).toBe(true);
  });

  it("is false when only one seated player remains", () => {
    const rows = [
      { playerId: "p1", score: 4, hasLeft: false },
      { playerId: "p2", score: 4, hasLeft: true },
    ];
    expect(needsSuddenDeath(rows, 1, 1, false)).toBe(false);
  });
});

describe("Sudden death", () => {
  it("plays one extra round after a tie at the top, with the multiplier never applied", () => {
    const t = Table.started({ options: { rounds: 1 } });
    submitAll(t, ["Sydney", "Perth", "Brisbane", "Adelaide"]);
    // Everyone picks the truth: all four tie at 4 (final round doubles 2 x2).
    for (const voter of ["p1", "p2", "p3", "p4"]) t.voteFor(voter, truthIndex(t));
    expect(t.phase).toBe("Reveal");
    t.tick(15_000);
    // The sudden-death round: one past the total, flagged, un-doubled.
    expect(t.phase).toBe("Writing");
    expect(t.state.roundNumber).toBe(2);
    expect(t.state.totalRounds).toBe(1);
    expect(t.state.suddenDeath).toBe(true);
    t.submitFake("p1", "Melbourne");
    t.submitFake("p2", "Hobart");
    t.submitFake("p3", "Darwin");
    t.submitFake("p4", "Adelaide");
    for (const voter of ["p1", "p2", "p3", "p4"]) t.voteFor(voter, truthIndex(t));
    expect(t.phase).toBe("Reveal");
    // Base points are 2; the multiplier never applies to sudden-death rounds.
    expect(t.priv.scores).toEqual({ p1: 6, p2: 6, p3: 6, p4: 6 });
    expect(t.state.results.map((r) => r.roundPoints)).toEqual([2, 2, 2, 2]);
  });

  it("lets everyone play and counts only contenders' points", () => {
    const t = Table.started({ options: { rounds: 2 } });
    // Round 1 (not final): p1/p2 fool each other, p3/p4 guess the truth.
    tiedAtTop(t);
    t.tick(15_000);
    expect(t.phase).toBe("Writing");
    expect(t.state.roundNumber).toBe(2);
    // Round 2 (final): same pattern, doubled.
    tiedAtTop(t);
    expect(t.phase).toBe("Reveal");
    t.tick(15_000);
    // Tie between p3 and p4 (4 each) at the top; p1/p2 at 3 — sudden death.
    expect(t.phase).toBe("Writing");
    expect(t.state.roundNumber).toBe(3);
    expect(t.state.suddenDeath).toBe(true);
    submitAll(t, ["Melbourne", "Hobart", "Darwin", "Adelaide"]);
    // p3 (contender) finds the truth; p4 (contender) picks p1's fake; p1 (non-contender)
    // picks p3's fake; p2 (non-contender) picks p4's fake.
    t.voteFor("p3", truthIndex(t));
    t.voteFor("p4", indexOf(t, "Melbourne"));
    t.voteFor("p1", indexOf(t, "Darwin"));
    t.voteFor("p2", indexOf(t, "Adelaide"));
    expect(t.phase).toBe("Reveal");
    // Non-contenders' fakes stay in the option list and keep their vote counts...
    const melbourne = t.state.choices.find((o) => o.text === "Melbourne");
    expect(melbourne?.votes).toBe(1);
    // ...but their awards are suppressed.
    expect(t.state.results.map((r) => r.playerId).sort()).toEqual(["p3", "p4"]);
    expect(t.state.results.find((r) => r.playerId === "p3")?.roundPoints).toBe(3);
    expect(t.state.results.find((r) => r.playerId === "p4")?.roundPoints).toBe(1);
    expect(t.priv.scores).toEqual({ p1: 3, p2: 3, p3: 9, p4: 7 });
    t.tick(15_000);
    expect(t.phase).toBe("Results");
    // The winner is the higher total after the sudden-death round.
    expect(t.state.scoreboard[0]?.playerId).toBe("p3");
    expect(t.state.scoreboard[0]?.score).toBe(9);
  });

  it("skips the extra round when the leader is clear", () => {
    const t = Table.started({ options: { rounds: 1 } });
    t.submitFake("p1", "Sydney");
    t.submitFake("p2", "Perth");
    t.submitFake("p3", "Brisbane");
    t.submitFake("p4", "Adelaide");
    t.voteFor("p1", truthIndex(t));
    t.voteFor("p2", indexOf(t, "Brisbane"));
    t.voteFor("p3", indexOf(t, "Sydney"));
    t.voteFor("p4", indexOf(t, "Perth"));
    t.tick(15_000);
    expect(t.phase).toBe("Results");
    expect(t.state.roundNumber).toBe(1);
    expect(t.state.suddenDeath).toBe(false);
  });

  it("goes to Results as a shared win when the tie persists, with no second extra round", () => {
    const t = Table.started({ options: { rounds: 1 } });
    submitAll(t, ["Sydney", "Perth", "Brisbane", "Adelaide"]);
    for (const voter of ["p1", "p2", "p3", "p4"]) t.voteFor(voter, truthIndex(t));
    t.tick(15_000);
    expect(t.state.roundNumber).toBe(2);
    // The sudden-death round ties the board again: everybody picks truth again.
    submitAll(t, ["Melbourne", "Hobart", "Darwin", "Adelaide"]);
    for (const voter of ["p1", "p2", "p3", "p4"]) t.voteFor(voter, truthIndex(t));
    expect(t.phase).toBe("Reveal");
    t.tick(15_000);
    // No second extra round: the game ends on the shared win.
    expect(t.phase).toBe("Results");
    expect(t.state.roundNumber).toBe(2);
    expect(t.state.suddenDeath).toBe(true);
    const rows = t.state.scoreboard.map((s) => [s.playerId, s.score]);
    expect(rows).toEqual([
      ["p1", 6],
      ["p2", 6],
      ["p3", 6],
      ["p4", 6],
    ]);
  });

  it("resets state.suddenDeath when the host plays again", () => {
    const t = Table.started({ options: { rounds: 1 } });
    submitAll(t, ["Sydney", "Perth", "Brisbane", "Adelaide"]);
    for (const voter of ["p1", "p2", "p3", "p4"]) t.voteFor(voter, truthIndex(t));
    t.tick(15_000);
    submitAll(t, ["Melbourne", "Hobart", "Darwin", "Adelaide"]);
    for (const voter of ["p1", "p2", "p3", "p4"]) t.voteFor(voter, truthIndex(t));
    t.tick(15_000);
    expect(t.phase).toBe("Results");
    expect(t.state.suddenDeath).toBe(true);
    t.act("p1", "PLAY_AGAIN");
    expect(t.phase).toBe("Lobby");
    expect(t.state.suddenDeath).toBe(false);
    expect(t.state.roundNumber).toBe(0);
  });

  it("never adds the extra round when suddenDeath is turned off", () => {
    const t = Table.started({ options: { rounds: 1, suddenDeath: false } });
    submitAll(t, ["Sydney", "Perth", "Brisbane", "Adelaide"]);
    for (const voter of ["p1", "p2", "p3", "p4"]) t.voteFor(voter, truthIndex(t));
    t.tick(15_000);
    expect(t.phase).toBe("Results");
    expect(t.state.roundNumber).toBe(1);
    expect(t.state.suddenDeath).toBe(false);
  });

  it("does not break the round when a contender leaves during it", () => {
    const t = Table.started({ options: { rounds: 2 } });
    tiedAtTop(t);
    t.tick(15_000);
    tiedAtTop(t);
    t.tick(15_000);
    expect(t.state.roundNumber).toBe(3);
    expect(t.state.suddenDeath).toBe(true);
    // p3 (a contender) leaves in the sudden-death Writing phase.
    t.submitFake("p1", "Melbourne");
    t.submitFake("p2", "Hobart");
    t.submitFake("p3", "Darwin");
    t.leave("p3");
    expect(t.phase).toBe("Writing");
    t.submitFake("p4", "Adelaide");
    expect(t.phase).toBe("Voting");
    t.voteFor("p4", truthIndex(t));
    t.voteFor("p1", indexOf(t, "Adelaide"));
    t.voteFor("p2", indexOf(t, "Melbourne"));
    expect(t.phase).toBe("Reveal");
    // The round proceeded and p4 (still seated) still scored.
    expect(t.priv.scores).toEqual({ p1: 3, p2: 3, p3: 6, p4: 9 });
    expect(t.state.results.map((r) => r.playerId)).toEqual(["p4"]);
    t.tick(15_000);
    expect(t.phase).toBe("Results");
    const rows = t.state.scoreboard.map((s) => [s.playerId, s.score, s.hasLeft]);
    expect(rows).toEqual([
      ["p4", 9, false],
      ["p1", 3, false],
      ["p2", 3, false],
      ["p3", 6, true],
    ]);
  });

  it("ends the game when a departure drops the room below the minimum", () => {
    const t = Table.started({ players: 3, options: { rounds: 1 } });
    t.submitFake("p1", "Sydney");
    t.submitFake("p2", "Perth");
    t.submitFake("p3", "Brisbane");
    for (const voter of ["p1", "p2", "p3"]) t.voteFor(voter, truthIndex(t));
    t.tick(15_000);
    expect(t.state.roundNumber).toBe(2);
    expect(t.state.suddenDeath).toBe(true);
    t.leave("p3");
    expect(t.phase).toBe("Lobby");
    expect(t.state.notice).toBe("Fewer than 3 players were left, so the game ended.");
    expect(t.state.suddenDeath).toBe(false);
  });
});
