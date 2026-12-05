import { type ActionLogEntry, getActionLog } from "@openparty/core";
import { replayLog } from "@openparty/core/testing";
import { describe, expect, it } from "vitest";
import { bloodhound, easyMark, masterBluffer, quickFibber } from "../../src/awards.js";
import { promptsFromArray } from "../../src/content/PromptRepository.js";
import { createBluffGame } from "../../src/game.js";
import { BluffOptionsSchema } from "../../src/options.js";
import { BluffPrivate } from "../../src/private.js";
import { BluffState } from "../../src/state.js";
import { FIXTURE_PROMPTS, Table } from "./support.js";

const repo = promptsFromArray(FIXTURE_PROMPTS);

const record = (
  fakes: Array<{ authorId: string; text: string; votes: number }>,
  opts: { roundNumber?: number; truthVoters?: string[]; fakeVoters?: string[] } = {},
) => ({
  roundNumber: opts.roundNumber ?? 1,
  promptText: "Q",
  fakes,
  truthVoters: opts.truthVoters ?? [],
  fakeVoters: opts.fakeVoters ?? [],
});

describe("award reducers", () => {
  it("masterBluffer sums the fooled votes of each author across rounds, skipping house decoys and zero-vote authors", () => {
    const priv = new BluffPrivate(repo);
    priv.awardHistory.push(
      record([
        { authorId: "p1", text: "Sydney", votes: 3 },
        { authorId: "", text: "House fake", votes: 4 },
        { authorId: "p2", text: "Perth", votes: 0 },
      ]),
      record([{ authorId: "p1", text: "Brisbane", votes: 2 }], { roundNumber: 2 }),
    );
    expect(masterBluffer(priv).reduce([], [])).toEqual(new Map([["p1", 5]]));
  });

  it("masterBluffer has no data without any fake", () => {
    expect(masterBluffer(new BluffPrivate(repo)).reduce([], [])).toEqual(new Map());
  });

  it("bloodhound counts truth guesses per player across rounds", () => {
    const priv = new BluffPrivate(repo);
    priv.awardHistory.push(
      record([], { truthVoters: ["p1", "p2"] }),
      record([], { roundNumber: 2, truthVoters: ["p1"] }),
    );
    expect(bloodhound(priv).reduce([], [])).toEqual(
      new Map([
        ["p1", 2],
        ["p2", 1],
      ]),
    );
  });

  it("easyMark requires two fake votes and sums them across rounds", () => {
    const priv = new BluffPrivate(repo);
    priv.awardHistory.push(
      record([], { fakeVoters: ["p1", "p2"] }),
      record([], { roundNumber: 2, fakeVoters: ["p1"] }),
    );
    expect(easyMark(priv).reduce([], [])).toEqual(new Map([["p1", 2]]));
  });

  it("easyMark has no data when nobody casts two fake votes", () => {
    const priv = new BluffPrivate(repo);
    priv.awardHistory.push(record([], { fakeVoters: ["p1"] }));
    expect(easyMark(priv).reduce([], [])).toEqual(new Map());
  });

  it("quickFibber keeps the smallest per-player delta across Writing windows", () => {
    const entries: ActionLogEntry[] = [
      { seq: 1, t: 0, phase: "Writing", kind: "enter" },
      {
        seq: 2,
        t: 900,
        phase: "Writing",
        kind: "action",
        actionType: "SUBMIT_FAKE",
        senderId: "p1",
      },
      { seq: 3, t: 100, phase: "Voting", kind: "enter" }, // another phase's enter is ignored
      { seq: 4, t: 1800, phase: "Writing", kind: "enter" },
      {
        seq: 5,
        t: 1900,
        phase: "Writing",
        kind: "action",
        actionType: "SUBMIT_FAKE",
        senderId: "p2",
      },
      {
        seq: 6,
        t: 2000,
        phase: "Writing",
        kind: "action",
        actionType: "CAST_VOTE",
        senderId: "p2",
      },
      {
        seq: 7,
        t: 2200,
        phase: "Writing",
        kind: "action",
        actionType: "SUBMIT_FAKE",
        senderId: "p1",
      },
    ];
    expect(quickFibber.reduce(entries, [])).toEqual(
      new Map([
        ["p1", 400],
        ["p2", 100],
      ]),
    );
  });

  it("quickFibber ignores actions before the first Writing enter", () => {
    const entries: ActionLogEntry[] = [
      {
        seq: 1,
        t: 100,
        phase: "Writing",
        kind: "action",
        actionType: "SUBMIT_FAKE",
        senderId: "p1",
      },
    ];
    expect(quickFibber.reduce(entries, [])).toEqual(new Map());
  });
});

const indexOf = (t: Table, text: string): number =>
  t.state.choices.findIndex((o) => o.text === text);

/** The index of the truth option in the shuffled choices. */
const truthIndexOf = (t: Table): number =>
  t.state.choices.findIndex((o) => o.id === t.priv.truthOptionId);

/** One fake per player, in p1..p4 order. */
const FAKES = ["Sydney", "Perth", "Brisbane", "Adelaide"] as const;

/** Submits the four fakes, then has every voter cast for the option whose text matches (or the truth with "truth"). */
const playRound = (t: Table, votes: Array<[voter: string, text: string | "truth"]>): void => {
  t.submitFake("p1", FAKES[0]);
  t.submitFake("p2", FAKES[1]);
  t.submitFake("p3", FAKES[2]);
  t.submitFake("p4", FAKES[3]);
  for (const [voter, target] of votes) {
    t.voteFor(voter, target === "truth" ? truthIndexOf(t) : indexOf(t, target));
  }
};

/** The single round of a `rounds: 1` game, driven to the Results screen. */
const playToResults = (t: Table, votes: Array<[string, string]>): void => {
  playRound(t, votes);
  t.tick(20_000);
};

const award = (t: Table, id: string) => t.state.awards.find((a) => a.id === id);

describe("awards — Master Bluffer", () => {
  it("wins with the most fooled votes across the game, counting a player fooled in several rounds each time", () => {
    const t = Table.started({ options: { rounds: 2 } });
    // Round 1: Sydney(p1) 2 votes, Brisbane(p3) 1 vote.
    playRound(t, [
      ["p1", "Brisbane"],
      ["p2", "Sydney"],
      ["p3", "Sydney"],
      ["p4", "truth"],
    ]);
    t.tick(20_000);
    expect(t.phase).toBe("Writing");
    // Round 2: Sydney(p1) 2 votes, Perth(p2) 1 vote, Adelaide(p4) 1 vote.
    playRound(t, [
      ["p1", "Perth"],
      ["p2", "Sydney"],
      ["p3", "Adelaide"],
      ["p4", "Sydney"],
    ]);
    t.tick(20_000);
    expect(t.phase).toBe("Results");
    // p1: 2 + 2 = 4. p2: 1. p3: 1. p4: 1.
    expect([...(award(t, "master-bluffer")?.winnerNames ?? [])]).toEqual(["p1"]);
    expect(award(t, "master-bluffer")?.detail).toBe("4 votes received");
  });

  it("shares the award with a player tied at the same total", () => {
    const t = Table.started({ options: { rounds: 1 } });
    // Sydney(p1) 2 votes, Perth(p2) 2 votes: p1 and p2 tie at the top, so there is a
    // sudden-death round. Everyone guesses the truth again — the board ties, the game ends.
    playToResults(t, [
      ["p1", "Perth"],
      ["p2", "Sydney"],
      ["p3", "Perth"],
      ["p4", "Sydney"],
    ]);
    playRound(t, [
      ["p1", "truth"],
      ["p2", "truth"],
      ["p3", "truth"],
      ["p4", "truth"],
    ]);
    t.tick(20_000);
    expect(t.phase).toBe("Results");
    expect([...(award(t, "master-bluffer")?.winnerNames ?? [])].sort()).toEqual(["p1", "p2"]);
    expect(award(t, "master-bluffer")?.detail).toBe("2 votes received");
  });

  it("is absent when no fake earned a vote", () => {
    const t = Table.started({ options: { rounds: 1 } });
    playToResults(t, [
      ["p1", "truth"],
      ["p2", "truth"],
      ["p3", "truth"],
      ["p4", "truth"],
    ]);
    expect(award(t, "master-bluffer")).toBeUndefined();
  });
});

describe("awards — Bloodhound", () => {
  it("goes to the player who found the most truths across the game", () => {
    const t = Table.started({ options: { rounds: 2 } });
    // Round 1: p1 and p4 find the truth.
    playRound(t, [
      ["p1", "truth"],
      ["p2", "Sydney"],
      ["p3", "Perth"],
      ["p4", "truth"],
    ]);
    t.tick(20_000);
    expect(t.phase).toBe("Writing");
    // Round 2: p1 finds the truth again.
    playRound(t, [
      ["p1", "truth"],
      ["p2", "Adelaide"],
      ["p3", "Perth"],
      ["p4", "Sydney"],
    ]);
    t.tick(20_000);
    expect(t.phase).toBe("Results");
    // p1: 2 truths. p4: 1.
    expect([...(award(t, "bloodhound")?.winnerNames ?? [])]).toEqual(["p1"]);
    expect(award(t, "bloodhound")?.detail).toBe("2 truths found");
  });

  it("shares the award with a player tied at the same count", () => {
    const t = Table.started({ options: { rounds: 1 } });
    playToResults(t, [
      ["p1", "truth"],
      ["p2", "Sydney"],
      ["p3", "truth"],
      ["p4", "Sydney"],
    ]);
    expect([...(award(t, "bloodhound")?.winnerNames ?? [])].sort()).toEqual(["p1", "p3"]);
    expect(award(t, "bloodhound")?.detail).toBe("1 truth found");
  });

  it("is absent when nobody found the truth", () => {
    const t = Table.started({ options: { rounds: 1 } });
    playToResults(t, [
      ["p1", "Brisbane"],
      ["p2", "Brisbane"],
      ["p3", "Perth"],
      ["p4", "Perth"],
    ]);
    expect(award(t, "bloodhound")).toBeUndefined();
  });
});

describe("awards — Easy Mark", () => {
  it("goes to the player who cast the most votes for a fake, requiring at least two such votes", () => {
    const t = Table.started({ options: { rounds: 2 } });
    // Round 1: p1 is the only voter who casts a fake vote.
    playRound(t, [
      ["p1", "Brisbane"],
      ["p2", "truth"],
      ["p3", "truth"],
      ["p4", "truth"],
    ]);
    t.tick(20_000);
    expect(t.phase).toBe("Writing");
    // Round 2: everyone casts one fake vote.
    playRound(t, [
      ["p1", "Perth"],
      ["p2", "Sydney"],
      ["p3", "Perth"],
      ["p4", "Sydney"],
    ]);
    t.tick(20_000);
    expect(t.phase).toBe("Results");
    // p1: 1 + 1 = 2 fake votes. p2: 1. p3: 1. p4: 1.
    expect([...(award(t, "easy-mark")?.winnerNames ?? [])]).toEqual(["p1"]);
    expect(award(t, "easy-mark")?.detail).toBe("2 votes cast for a fake");
  });

  it("shares the award with a player tied at the same count", () => {
    const t = Table.started({ options: { rounds: 2 } });
    // Round 1: only p1 and p2 cast fake votes.
    playRound(t, [
      ["p1", "Brisbane"],
      ["p2", "Sydney"],
      ["p3", "truth"],
      ["p4", "truth"],
    ]);
    t.tick(20_000);
    expect(t.phase).toBe("Writing");
    // Round 2: same two players again.
    playRound(t, [
      ["p1", "Brisbane"],
      ["p2", "Sydney"],
      ["p3", "truth"],
      ["p4", "truth"],
    ]);
    t.tick(20_000);
    expect(t.phase).toBe("Results");
    // p1: 1 + 1 = 2. p2: 1 + 1 = 2.
    expect([...(award(t, "easy-mark")?.winnerNames ?? [])].sort()).toEqual(["p1", "p2"]);
  });

  it("is absent when no player casts two fake votes", () => {
    const t = Table.started({ options: { rounds: 1 } });
    playToResults(t, [
      ["p1", "Brisbane"],
      ["p2", "Sydney"],
      ["p3", "Perth"],
      ["p4", "truth"],
    ]);
    expect(award(t, "easy-mark")).toBeUndefined();
  });
});

describe("awards — Quick Fibber", () => {
  it("goes to the player with the smallest enter-to-SUBMIT_FAKE delta", () => {
    const t = Table.started({ options: { rounds: 1 } });
    t.submitFake("p1", "Sydney"); // 0 ms
    t.tick(400);
    t.submitFake("p2", "Perth"); // 400 ms
    t.tick(100);
    t.submitFake("p3", "Brisbane"); // 500 ms
    t.tick(100);
    t.submitFake("p4", "Adelaide"); // 600 ms
    expect(t.phase).toBe("Voting");
    t.voteFor("p1", truthIndexOf(t));
    t.voteFor("p2", indexOf(t, "Sydney"));
    t.voteFor("p3", indexOf(t, "Perth"));
    t.voteFor("p4", indexOf(t, "Brisbane"));
    t.tick(20_000);
    expect(t.phase).toBe("Results");
    expect([...(award(t, "quick-fibber")?.winnerNames ?? [])]).toEqual(["p1"]);
    expect(award(t, "quick-fibber")?.detail).toBe("0 ms");
  });

  it("formats the winner's delta in seconds past one second", () => {
    const t = Table.started({ options: { rounds: 1 } });
    t.tick(1200);
    t.submitFake("p1", "Sydney");
    t.submitFake("p2", "Perth");
    t.submitFake("p3", "Brisbane");
    t.submitFake("p4", "Adelaide");
    t.voteFor("p1", truthIndexOf(t));
    t.voteFor("p2", indexOf(t, "Sydney"));
    t.voteFor("p3", indexOf(t, "Perth"));
    t.voteFor("p4", indexOf(t, "Brisbane"));
    t.tick(20_000);
    expect([...(award(t, "quick-fibber")?.winnerNames ?? [])]).toEqual(["p1", "p2", "p3", "p4"]);
    expect(award(t, "quick-fibber")?.detail).toBe("1.2 s");
  });

  it("is absent when no fake was submitted", () => {
    const t = Table.started({ options: { rounds: 1 } });
    t.tick(45_000); // the writing window runs out
    expect(t.phase).toBe("Results");
    expect(award(t, "quick-fibber")).toBeUndefined();
  });
});

describe("the fake of the game", () => {
  it("is the fake that earned the most votes in one round, written with its author, prompt and votes", () => {
    const t = Table.started({ options: { rounds: 1 } });
    // Sydney(p1) earned 3 votes.
    playToResults(t, [
      ["p1", "Perth"],
      ["p2", "Sydney"],
      ["p3", "Sydney"],
      ["p4", "Sydney"],
    ]);
    expect(t.state.bestFake).toHaveLength(1);
    const best = t.state.bestFake[0];
    expect(best?.text).toBe("Sydney");
    expect(best?.authorName).toBe("p1");
    expect(best?.promptText).toBe("What is the capital of Australia?");
    expect(best?.votes).toBe(3);
  });

  it("breaks a cross-round tie in favor of the earliest round", () => {
    const t = Table.started({ options: { rounds: 2 } });
    // Round 1: Sydney(p1) earns 2 votes.
    playRound(t, [
      ["p1", "Brisbane"],
      ["p2", "Sydney"],
      ["p3", "Sydney"],
      ["p4", "truth"],
    ]);
    t.tick(20_000);
    expect(t.phase).toBe("Writing");
    // Round 2: Sydney(p1) earns 2 votes again.
    playRound(t, [
      ["p1", "Perth"],
      ["p2", "Sydney"],
      ["p3", "Sydney"],
      ["p4", "truth"],
    ]);
    t.tick(20_000);
    // p1 and p4 tie at the top, so there is a sudden-death round; everyone guesses the truth.
    playRound(t, [
      ["p1", "truth"],
      ["p2", "truth"],
      ["p3", "truth"],
      ["p4", "truth"],
    ]);
    t.tick(20_000);
    expect(t.phase).toBe("Results");
    expect(t.state.bestFake).toHaveLength(1);
    const best = t.state.bestFake[0];
    // Round 1's prompt (the earliest round), not round 2's.
    expect(best?.text).toBe("Sydney");
    expect(best?.promptText).toBe("What is the capital of Australia?");
    expect(best?.votes).toBe(2);
  });

  it("includes a house decoy that wins, with its remembered authorship", () => {
    const t = Table.started({
      players: 3,
      options: { rounds: 1 },
      prompts: [
        {
          id: "p1",
          question: "What is the capital of Australia?",
          truth: "Canberra",
          decoys: ["fake decoy", "fake decoy two"],
        },
        ...FIXTURE_PROMPTS.slice(1),
      ],
    });
    // Only p1 submits; the round tops up to three fakes with the prompt's decoys.
    t.submitFake("p1", "Sydney");
    t.tick(45_000); // the writing window runs out
    expect(t.phase).toBe("Voting");
    t.voteFor("p1", truthIndexOf(t));
    t.voteFor("p2", indexOf(t, "fake decoy"));
    t.voteFor("p3", indexOf(t, "fake decoy"));
    t.tick(20_000);
    expect(t.phase).toBe("Results");
    expect(t.state.bestFake).toHaveLength(1);
    const best = t.state.bestFake[0];
    expect(best?.text).toBe("fake decoy");
    expect(best?.authorName).toBe("House fake");
    expect(best?.votes).toBe(2);
    expect(award(t, "master-bluffer")).toBeUndefined();
    expect([...(award(t, "bloodhound")?.winnerNames ?? [])]).toEqual(["p1"]);
  });

  it("is absent when no fake earned a vote", () => {
    const t = Table.started({ options: { rounds: 1 } });
    playToResults(t, [
      ["p1", "truth"],
      ["p2", "truth"],
      ["p3", "truth"],
      ["p4", "truth"],
    ]);
    expect(t.state.bestFake).toHaveLength(0);
  });
});

describe("the ceremony", () => {
  it("writes awards and the fake of the game at the final results", () => {
    const t = Table.started({ options: { rounds: 1 } });
    // Sydney(p1) 1 vote (p2), Brisbane(p3) 1 vote (p1); p3 and p4 find the truth.
    playToResults(t, [
      ["p1", "Brisbane"],
      ["p2", "Sydney"],
      ["p3", "truth"],
      ["p4", "truth"],
    ]);
    expect(t.phase).toBe("Results");
    expect([...t.state.awards].map((a) => a.id)).toEqual([
      "master-bluffer",
      "bloodhound",
      "quick-fibber",
    ]);
    expect([...(award(t, "master-bluffer")?.winnerNames ?? [])].sort()).toEqual(["p1", "p3"]);
    expect(award(t, "master-bluffer")?.detail).toBe("1 vote received");
    expect([...(award(t, "bloodhound")?.winnerNames ?? [])]).toEqual(["p3", "p4"]);
    expect([...(award(t, "quick-fibber")?.winnerNames ?? [])]).toEqual(["p1", "p2", "p3", "p4"]);
    expect(t.state.bestFake).toHaveLength(1);
    expect(t.state.bestFake[0]?.votes).toBe(1);
  });

  it("lets a leaver hold an award, shown with their remembered name", () => {
    const t = Table.started({ options: { rounds: 1 } });
    // Adelaide(p4) earned 2 votes (p1 and p2); Perth(p2) 1; Sydney(p1) 1
    playRound(t, [
      ["p1", "Adelaide"],
      ["p2", "Adelaide"],
      ["p3", "Sydney"],
      ["p4", "Brisbane"],
    ]);
    expect(t.phase).toBe("Reveal");
    t.leave("p4");
    t.tick(20_000);
    expect(t.phase).toBe("Results");
    const master = award(t, "master-bluffer");
    expect([...(master?.winnerNames ?? [])]).toEqual(["p4"]);
    expect(master?.detail).toBe("2 votes received");
    expect(t.state.bestFake[0]?.authorName).toBe("p4");
    expect(t.state.bestFake[0]?.votes).toBe(2);
  });

  it("clears awards and the fake of the game when a new game starts", () => {
    const t = Table.started({ options: { rounds: 1 } });
    playToResults(t, [
      ["p1", "Brisbane"],
      ["p2", "Sydney"],
      ["p3", "truth"],
      ["p4", "truth"],
    ]);
    expect(t.state.awards.length).toBeGreaterThan(0);
    t.act("p1", "PLAY_AGAIN");
    expect(t.phase).toBe("Lobby");
    expect(t.state.awards).toHaveLength(0);
    expect(t.state.bestFake).toHaveLength(0);
  });
});

describe("awards — replay", () => {
  it("reproduces the final awards and the fake of the game on replay", () => {
    const definition = createBluffGame({ prompts: promptsFromArray(FIXTURE_PROMPTS) });
    const options = BluffOptionsSchema.parse({ rounds: 1 });
    const t = new Table({ players: 4, seed: 7, options: { rounds: 1 } });
    t.start();
    t.submitFake("p1", "Sydney");
    t.tick(100);
    t.submitFake("p2", "Perth");
    t.tick(50);
    t.submitFake("p3", "Brisbane");
    t.tick(10);
    t.submitFake("p4", "Adelaide");
    t.voteFor("p1", truthIndexOf(t));
    t.voteFor("p2", indexOf(t, "Sydney"));
    t.voteFor("p3", indexOf(t, "Perth"));
    t.voteFor("p4", indexOf(t, "Sydney"));
    t.tick(20_000);
    expect(t.phase).toBe("Results");

    const log = getActionLog(t.priv);
    if (log === undefined) throw new Error("expected an action log");
    const { states } = replayLog(definition, log, { state: new BluffState(), options });
    const last = states[states.length - 1];
    const live = [...t.state.awards].map((a) => [a.id, [...a.winnerNames], a.detail]);
    const replayed = [...(last?.awards ?? [])].map((a) => [a.id, [...a.winnerNames], a.detail]);
    expect(replayed).toEqual(live);
    expect([...(last?.bestFake ?? [])].map((b) => [b.text, b.authorName, b.votes])).toEqual(
      [...t.state.bestFake].map((b) => [b.text, b.authorName, b.votes]),
    );
  });
});
