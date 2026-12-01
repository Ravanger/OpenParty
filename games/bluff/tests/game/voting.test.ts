import { describe, expect, it } from "vitest";
import type { Prompt } from "../../src/content/PromptRepository.js";
import { Table } from "./support.js";

const DECOY_PROMPT: Prompt = {
  id: "p1",
  question: "What is the capital of Australia?",
  truth: "Canberra",
  decoys: ["decoy one", "decoy two", "decoy three"],
};

const DECOY_TABLE = (extra: Record<string, unknown> = {}): Table =>
  Table.started({ prompts: [DECOY_PROMPT], ...extra });

const submitAll = (t: Table): void => {
  t.submitFake("p1", "Sydney");
  t.submitFake("p2", "Perth");
  t.submitFake("p3", "Brisbane");
  t.submitFake("p4", "Adelaide");
};

const indexOf = (t: Table, text: string): number =>
  t.state.choices.findIndex((o) => o.text === text);

describe("Voting", () => {
  it("builds one option per submitted fake plus the truth, with no author info", () => {
    const t = Table.started();
    submitAll(t);
    expect(t.phase).toBe("Voting");
    expect(t.state.choices.length).toBe(5);
    const texts = t.state.choices.map((o) => o.text).sort();
    expect(texts).toEqual(["Adelaide", "Brisbane", "Canberra", "Perth", "Sydney"]);
    for (const option of t.state.choices) {
      expect(option.authorName).toBe("");
      expect(option.votes).toBe(0);
    }
  });

  it("omits the fake of a player who never submitted", () => {
    const t = Table.started();
    t.submitFake("p1", "Sydney");
    t.submitFake("p2", "Perth");
    t.submitFake("p3", "Brisbane");
    t.tick(45_000);
    expect(t.phase).toBe("Voting");
    expect(t.state.choices.length).toBe(4);
  });

  it("skips Voting and Reveal to the next round when nobody wrote a fake", () => {
    const t = Table.started({ options: { rounds: 2 } });
    t.tick(45_000);
    expect(t.phase).toBe("Writing");
    expect(t.state.roundNumber).toBe(2);
    expect(t.state.promptText).toBe("Which ocean is the largest on Earth?");
  });

  it("skips to Results when nobody wrote a fake in the final round", () => {
    const t = Table.started({ options: { rounds: 1 } });
    t.tick(45_000);
    expect(t.phase).toBe("Results");
  });

  it("keeps the fake of an author who is disconnected when Voting starts", () => {
    const t = Table.started();
    t.submitFake("p1", "Sydney");
    t.submitFake("p2", "Perth");
    t.submitFake("p4", "Adelaide");
    t.drop("p4");
    t.submitFake("p3", "Brisbane");
    expect(t.phase).toBe("Voting");
    const texts = t.state.choices.map((o) => o.text).sort();
    expect(texts).toEqual(["Adelaide", "Brisbane", "Canberra", "Perth", "Sydney"]);
  });

  it("ignores an inactive seat when building options", () => {
    const t = Table.started();
    t.joinLate("p5");
    submitAll(t);
    expect(t.phase).toBe("Voting");
    expect(t.state.choices.length).toBe(5);
  });

  it("shuffles options deterministically for the same seed", () => {
    const run = (seed: number) => {
      const t = Table.started({ seed });
      submitAll(t);
      return t.state.choices.map((o) => o.id).join("|");
    };
    expect(run(42)).toBe(run(42));
  });

  it("tracks the truth option privately and keeps authorship off the synced state", () => {
    const t = Table.started();
    submitAll(t);
    const truthOption = t.state.choices.find((o) => o.text === "Canberra");
    expect(truthOption?.id).toBe(t.priv.truthOptionId);
    expect(t.priv.optionAuthor.get(t.priv.truthOptionId)).toBe("");
    for (const option of t.state.choices) {
      expect(option.authorName).toBe("");
    }
  });

  it("shows each player only their own private entry, with their own option id", () => {
    const t = Table.started();
    submitAll(t);
    const shown = t.host.views.filter((v) => v.op === "show");
    expect(shown.map((v) => v.playerId).sort()).toEqual(["p1", "p2", "p3", "p4"]);
    for (const view of shown) {
      expect(view.ref).toBe(t.state.mine.get(view.playerId));
    }
    for (const playerId of ["p1", "p2", "p3", "p4"]) {
      const own = t.state.choices.find((o) => t.priv.optionAuthor.get(o.id) === playerId);
      expect(t.state.mine.get(playerId)?.myOptionId).toBe(own?.id ?? "");
    }
  });

  it("gives a non-submitter an empty private entry", () => {
    const t = Table.started();
    t.submitFake("p1", "Sydney");
    t.submitFake("p2", "Perth");
    t.submitFake("p3", "Brisbane");
    t.tick(45_000);
    expect(t.state.mine.get("p4")?.myOptionId).toBe("");
  });

  it("stores a vote and counts it", () => {
    const t = Table.started();
    submitAll(t);
    t.voteFor("p1", 0);
    expect(t.priv.votes.get("p1")).toBe(t.state.choices[0]?.id);
    expect(t.state.votesCast).toBe(1);
    expect(t.state.votesExpected).toBe(4);
  });

  it("records the vote in the player's private state without erasing their own option", () => {
    const t = Table.started();
    submitAll(t);
    t.voteFor("p1", 0);
    const own = t.state.choices.find((o) => t.priv.optionAuthor.get(o.id) === "p1");
    expect(t.state.mine.get("p1")?.myVote).toBe(t.state.choices[0]?.id);
    expect(t.state.mine.get("p1")?.myOptionId).toBe(own?.id ?? "");
    expect(t.state.mine.get("p2")?.myVote).toBe("");
  });

  it("rejects a vote for an unknown option", () => {
    const t = Table.started();
    submitAll(t);
    const error = t.act("p1", "CAST_VOTE", { optionId: "nope" });
    expect(error?.message).toBe("Unknown option");
  });

  it("rejects a vote for the player's own fake", () => {
    const t = Table.started();
    submitAll(t);
    const ownIndex = t.state.choices.findIndex((o) => t.priv.optionAuthor.get(o.id) === "p1");
    const error = t.act("p1", "CAST_VOTE", { optionId: t.state.choices[ownIndex]?.id ?? "" });
    expect(error?.message).toBe("You cannot vote for your own answer");
  });

  it("rejects a second vote from the same player", () => {
    const t = Table.started();
    submitAll(t);
    t.voteFor("p1", 0);
    const otherIndex = t.state.choices.findIndex((o) => o.id !== t.priv.votes.get("p1"));
    const error = t.act("p1", "CAST_VOTE", { optionId: t.state.choices[otherIndex]?.id ?? "" });
    expect(error?.message).toBe("You already voted");
  });

  it("moves to Reveal once every active player has voted", () => {
    const t = Table.started();
    submitAll(t);
    for (const voter of ["p1", "p2", "p3"]) {
      const index = t.state.choices.findIndex((o) => t.priv.optionAuthor.get(o.id) !== voter);
      t.act(voter, "CAST_VOTE", { optionId: t.state.choices[index]?.id ?? "" });
    }
    expect(t.phase).toBe("Voting");
    const last = t.state.choices.findIndex((o) => t.priv.optionAuthor.get(o.id) !== "p4");
    t.act("p4", "CAST_VOTE", { optionId: t.state.choices[last]?.id ?? "" });
    expect(t.phase).toBe("Reveal");
  });

  it("moves to Reveal on the timeout, keeping partial votes", () => {
    const t = Table.started();
    submitAll(t);
    t.voteFor("p1", 0);
    t.tick(30_000);
    expect(t.phase).toBe("Reveal");
    expect(t.priv.votes.size).toBe(1);
  });

  it("moves to Reveal when a departure completes the votes", () => {
    const t = Table.started();
    submitAll(t);
    for (const voter of ["p1", "p2", "p3"]) {
      const index = t.state.choices.findIndex((o) => t.priv.optionAuthor.get(o.id) !== voter);
      t.act(voter, "CAST_VOTE", { optionId: t.state.choices[index]?.id ?? "" });
    }
    expect(t.phase).toBe("Voting");
    t.leave("p4");
    expect(t.phase).toBe("Reveal");
  });

  it("drops a leaver's vote and re-counts the expectation", () => {
    const t = Table.started();
    submitAll(t);
    t.voteFor("p4", 0);
    t.leave("p4");
    expect(t.priv.votes.has("p4")).toBe(false);
    expect(t.state.votesExpected).toBe(3);
    expect(t.state.votesCast).toBe(0);
  });

  it("ends the game when a departure drops the room below the minimum", () => {
    const t = Table.started({ players: 3 });
    t.submitFake("p1", "Sydney");
    t.submitFake("p2", "Perth");
    t.submitFake("p3", "Brisbane");
    t.leave("p3");
    expect(t.phase).toBe("Lobby");
    expect(t.state.notice).toBe("Fewer than 3 players were left, so the game ended.");
  });

  it("keeps a leaver's name on their option, result and scoreboard", () => {
    const t = Table.started();
    submitAll(t);
    t.leave("p4");
    t.voteFor("p1", indexOf(t, "Perth"));
    t.voteFor("p2", indexOf(t, "Sydney"));
    t.voteFor("p3", indexOf(t, "Adelaide"));
    expect(t.phase).toBe("Reveal");
    expect(t.state.choices.find((o) => o.text === "Adelaide")?.authorName).toBe("p4");
    expect(t.state.results.find((r) => r.playerId === "p4")?.name).toBe("p4");
    expect(t.state.scoreboard.find((s) => s.playerId === "p4")?.name).toBe("p4");
  });
});

describe("Voting — house decoys", () => {
  it("tops up a thin round with decoys from the prompt until there are three fakes", () => {
    const t = DECOY_TABLE();
    t.submitFake("p1", "Sydney");
    t.tick(45_000);
    expect(t.phase).toBe("Voting");
    const texts = t.state.choices.map((o) => o.text).sort();
    expect(texts).toEqual(["Canberra", "Sydney", "decoy one", "decoy two"]);
    expect(t.priv.decoyOptionIds.size).toBe(2);
    for (const decoy of t.state.choices.filter((o) => t.priv.decoyOptionIds.has(o.id))) {
      expect(t.priv.optionAuthor.get(decoy.id)).toBe("");
    }
  });

  it("tops up a round with zero fakes when houseDecoys is on", () => {
    const t = DECOY_TABLE();
    t.tick(45_000);
    expect(t.phase).toBe("Voting");
    const texts = t.state.choices.map((o) => o.text).sort();
    expect(texts).toEqual(["Canberra", "decoy one", "decoy three", "decoy two"]);
    expect(t.priv.decoyOptionIds.size).toBe(3);
  });

  it("skips Voting when the current prompt is missing from the repository", () => {
    const t = DECOY_TABLE();
    t.priv.currentPromptId = "missing";
    t.tick(45_000);
    expect(t.phase).toBe("Writing");
    expect(t.state.roundNumber).toBe(2);
  });

  it("skips Voting when houseDecoys is off and nobody wrote a fake", () => {
    const t = DECOY_TABLE({ options: { houseDecoys: false } });
    t.tick(45_000);
    expect(t.phase).toBe("Writing");
    expect(t.state.roundNumber).toBe(2);
  });

  it("plays a thin round as is when houseDecoys is off", () => {
    const t = DECOY_TABLE({ options: { houseDecoys: false } });
    t.submitFake("p1", "Sydney");
    t.tick(45_000);
    expect(t.phase).toBe("Voting");
    expect(t.state.choices.map((o) => o.text).sort()).toEqual(["Canberra", "Sydney"]);
  });

  it("never adds a decoy that collides with an existing fake after normalization", () => {
    const t = DECOY_TABLE({ prompts: [{ ...DECOY_PROMPT, decoys: ["Sydney", "decoy two"] }] });
    t.submitFake("p1", "Sydney!");
    t.tick(45_000);
    expect(t.phase).toBe("Voting");
    expect(t.state.choices.map((o) => o.text).sort()).toEqual(["Canberra", "Sydney!", "decoy two"]);
    expect(t.priv.decoyOptionIds.size).toBe(1);
  });

  it("shows a decoy as House fake at the reveal and scores nothing for it", () => {
    const t = DECOY_TABLE();
    t.submitFake("p1", "Sydney");
    t.tick(45_000);
    expect(t.phase).toBe("Voting");
    const decoyIndex = t.state.choices.findIndex((o) => o.text === "decoy one");
    const error = t.act("p1", "CAST_VOTE", { optionId: t.state.choices[decoyIndex]?.id ?? "" });
    expect(error).toBeUndefined();
    t.tick(30_000);
    expect(t.phase).toBe("Reveal");
    const decoy = t.state.choices.find((o) => o.text === "decoy one");
    expect(decoy?.authorName).toBe("House fake");
    expect(decoy?.votes).toBe(1);
    expect(t.priv.scores.p1 ?? 0).toBe(0);
    expect(t.state.results.find((r) => r.playerId === "p1")).toBeUndefined();
  });
});

describe("Voting — leavers", () => {
  it("keeps the fake of an author who leaves after Voting starts, and scores it below", () => {
    const t = Table.started();
    t.submitFake("p1", "Sydney");
    t.submitFake("p2", "Perth");
    t.submitFake("p3", "Brisbane");
    t.submitFake("p4", "Adelaide");
    expect(t.phase).toBe("Voting");
    t.leave("p4");
    expect(t.phase).toBe("Voting");
    const adelaide = t.state.choices.find((o) => o.text === "Adelaide");
    t.act("p1", "CAST_VOTE", { optionId: adelaide?.id ?? "" });
    t.tick(30_000);
    expect(t.phase).toBe("Reveal");
    const adelaideOption = t.state.choices.find((o) => o.text === "Adelaide");
    expect(adelaideOption?.authorName).toBe("p4");
    expect(adelaideOption?.votes).toBe(1);
    expect(t.state.results.find((r) => r.playerId === "p4")?.name).toBe("p4");
    expect(t.state.results.find((r) => r.playerId === "p4")?.roundPoints).toBe(1);
    expect(t.state.scoreboard.find((s) => s.playerId === "p4")?.hasLeft).toBe(true);
    expect(t.state.scoreboard.find((s) => s.playerId === "p4")?.score).toBe(1);
  });

  it("drops a leaver's vote and leaves it out of the reveal counts", () => {
    const t = Table.started();
    t.submitFake("p1", "Sydney");
    t.submitFake("p2", "Perth");
    t.submitFake("p3", "Brisbane");
    t.submitFake("p4", "Adelaide");
    expect(t.phase).toBe("Voting");
    t.act("p1", "CAST_VOTE", {
      optionId: t.state.choices.find((o) => o.text === "Perth")?.id ?? "",
    });
    t.leave("p1");
    t.tick(30_000);
    expect(t.phase).toBe("Reveal");
    expect(t.priv.votes.has("p1")).toBe(false);
    expect(t.state.choices.find((o) => o.text === "Perth")?.votes).toBe(0);
  });

  it("keeps a disconnected voter's vote across a reconnect", () => {
    const t = Table.started();
    t.submitFake("p1", "Sydney");
    t.submitFake("p2", "Perth");
    t.submitFake("p3", "Brisbane");
    t.submitFake("p4", "Adelaide");
    expect(t.phase).toBe("Voting");
    t.act("p1", "CAST_VOTE", {
      optionId: t.state.choices.find((o) => o.text === "Adelaide")?.id ?? "",
    });
    t.drop("p1");
    expect(t.priv.votes.has("p1")).toBe(true);
    t.rejoin("p1");
    expect(t.priv.votes.has("p1")).toBe(true);
    t.voteFor(
      "p2",
      t.state.choices.findIndex((o) => o.text === "Sydney"),
    );
    t.voteFor(
      "p3",
      t.state.choices.findIndex((o) => o.text === "Canberra"),
    );
    t.voteFor(
      "p4",
      t.state.choices.findIndex((o) => o.text === "Perth"),
    );
    expect(t.phase).toBe("Reveal");
    expect(t.state.choices.find((o) => o.text === "Adelaide")?.votes).toBe(1);
  });

  it("ends Voting early when everyone left has already voted", () => {
    const t = Table.started();
    t.submitFake("p1", "Sydney");
    t.submitFake("p2", "Perth");
    t.submitFake("p3", "Brisbane");
    t.submitFake("p4", "Adelaide");
    const otherIndex = (voter: string) =>
      t.state.choices.findIndex((o) => t.priv.optionAuthor.get(o.id) !== voter);
    t.act("p1", "CAST_VOTE", { optionId: t.state.choices[otherIndex("p1")]?.id ?? "" });
    t.act("p2", "CAST_VOTE", { optionId: t.state.choices[otherIndex("p2")]?.id ?? "" });
    t.act("p3", "CAST_VOTE", { optionId: t.state.choices[otherIndex("p3")]?.id ?? "" });
    expect(t.phase).toBe("Voting");
    t.leave("p4");
    expect(t.phase).toBe("Reveal");
  });
});
