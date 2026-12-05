import { afterEach, describe, expect, it, vi } from "vitest";
import { Award, BestFake, ScoreEntry } from "../../src/state.js";
import { ResultsViewModel } from "../../ui/viewmodels/ResultsViewModel.js";
import { connectedClient } from "../helpers/client.js";

const addScore = (
  c: ReturnType<typeof connectedClient>,
  id: string,
  name: string,
  score: number,
): void => {
  c.state.scoreboard.push(Object.assign(new ScoreEntry(), { playerId: id, name, score }));
};

describe("ResultsViewModel", () => {
  it("falls back to empty values before any state arrives", () => {
    const { manager } = connectedClient();
    manager.dispose();
    const vm = new ResultsViewModel(manager);
    expect(vm.rows).toEqual([]);
    expect(vm.headline).toBe("Nobody scored.");
    expect(vm.isHost).toBe(false);
  });

  it("reads the scoreboard as the server wrote it, ranked", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 5);
    addScore(c, c.me.id, "Me", 3);
    const vm = new ResultsViewModel(c.manager);
    expect(vm.rows).toEqual([
      { playerId: "ann-12345", name: "Ann", score: 5, hasLeft: false, rank: 1, isMe: false },
      { playerId: c.me.id, name: "Me", score: 3, hasLeft: false, rank: 2, isMe: true },
    ]);
    expect(vm.headline).toBe("Ann wins with 5 points!");
  });

  it("shares a rank across ties and skips the next one", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 5);
    addScore(c, "ben-12345", "Ben", 5);
    addScore(c, c.me.id, "Me", 3);
    const vm = new ResultsViewModel(c.manager);
    expect(vm.rows.map((row) => row.rank)).toEqual([1, 1, 3]);
  });

  it("ranks leavers after seated players", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 5);
    addScore(c, c.me.id, "Me", 4);
    c.state.scoreboard.push(
      Object.assign(new ScoreEntry(), {
        playerId: "ben-12345",
        name: "Ben",
        score: 9,
        hasLeft: true,
      }),
    );
    const vm = new ResultsViewModel(c.manager);
    expect(vm.rows.map((row) => [row.name, row.rank])).toEqual([
      ["Ann", 1],
      ["Me", 2],
      ["Ben", 3],
    ]);
  });

  it("builds podium steps for the top three seated rank groups", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 5);
    addScore(c, "ben-12345", "Ben", 3);
    addScore(c, c.me.id, "Me", 1);
    const vm = new ResultsViewModel(c.manager);
    expect(vm.podiumSteps.map((step) => [step.tier, step.players.map((p) => p.name)])).toEqual([
      [2, ["Ben"]],
      [1, ["Ann"]],
      [3, ["Me"]],
    ]);
  });

  it("keeps leavers off the podium", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 5);
    c.state.scoreboard.push(
      Object.assign(new ScoreEntry(), {
        playerId: "ben-12345",
        name: "Ben",
        score: 9,
        hasLeft: true,
      }),
    );
    const vm = new ResultsViewModel(c.manager);
    expect(vm.podiumSteps.map((step) => step.players.map((p) => p.name))).toEqual([["Ann"]]);
  });

  it("ignores a leaver tied with the top seated score", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 5);
    c.state.scoreboard.push(
      Object.assign(new ScoreEntry(), {
        playerId: "ben-12345",
        name: "Ben",
        score: 5,
        hasLeft: true,
      }),
    );
    const vm = new ResultsViewModel(c.manager);
    expect(vm.headline).toBe("Ann wins with 5 points!");
  });

  it("calls a tie and scores of zero correctly", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 4);
    addScore(c, "ben-12345", "Ben", 4);
    const vm = new ResultsViewModel(c.manager);
    expect(vm.headline).toBe("It's a tie!");

    c.state.scoreboard.clear();
    addScore(c, "ann-12345", "Ann", 0);
    expect(vm.headline).toBe("Nobody scored.");
  });

  it("offers play again to the host", async () => {
    const c = connectedClient({ role: "host" }, "Results");
    const vm = new ResultsViewModel(c.manager);
    expect(vm.isHost).toBe(true);
    await vm.playAgain();
    expect(c.room.requests).toContainEqual({ type: "ACTION", payload: { type: "PLAY_AGAIN" } });
  });
});

describe("awards and the fake of the game", () => {
  const addAward = (
    c: ReturnType<typeof connectedClient>,
    id: string,
    title: string,
    winnerNames: string[],
    detail: string,
  ): void => {
    const award = new Award();
    award.id = id;
    award.title = title;
    for (const name of winnerNames) award.winnerNames.push(name);
    award.detail = detail;
    c.state.awards.push(award);
  };

  it("reads the awards from the state, keeping every winner", () => {
    const c = connectedClient({}, "Results");
    addAward(c, "master-bluffer", "Master Bluffer", ["Ann", "Ben"], "7 votes received");
    addAward(c, "bloodhound", "Bloodhound", ["Ann"], "2 truths found");
    const vm = new ResultsViewModel(c.manager);
    expect(vm.awards).toEqual([
      {
        id: "master-bluffer",
        title: "Master Bluffer",
        winnerNames: ["Ann", "Ben"],
        detail: "7 votes received",
      },
      { id: "bloodhound", title: "Bloodhound", winnerNames: ["Ann"], detail: "2 truths found" },
    ]);
  });

  it("reads the best fake, or none", () => {
    const c = connectedClient({}, "Results");
    const vm = new ResultsViewModel(c.manager);
    expect(vm.bestFake).toBeUndefined();
    const best = new BestFake();
    best.text = "Canberra";
    best.authorId = "ann-12345";
    best.authorName = "Ann";
    best.promptText = "What is the capital of Australia?";
    best.votes = 3;
    c.state.bestFake.push(best);
    expect(vm.bestFake).toEqual({
      text: "Canberra",
      authorName: "Ann",
      promptText: "What is the capital of Australia?",
      votes: 3,
    });
  });

  it("is sudden death only when the server says so", () => {
    const c = connectedClient({}, "Results");
    const vm = new ResultsViewModel(c.manager);
    expect(vm.suddenDeath).toBe(false);
    c.state.suddenDeath = true;
    expect(vm.suddenDeath).toBe(true);
  });

  it("treats missing state as not sudden death, with no awards or best fake", () => {
    const { manager } = connectedClient();
    manager.dispose();
    const vm = new ResultsViewModel(manager);
    expect(vm.awards).toEqual([]);
    expect(vm.bestFake).toBeUndefined();
    expect(vm.suddenDeath).toBe(false);
  });
});

describe("winners and confetti", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("exposes the seated winners (leaders), empty when nobody scored", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 5);
    addScore(c, c.me.id, "Me", 5);
    addScore(c, "ben-12345", "Ben", 2);
    const vm = new ResultsViewModel(c.manager);
    expect(vm.winners.map((row) => row.name)).toEqual(["Ann", "Me"]);
    c.state.scoreboard.clear();
    addScore(c, "ann-12345", "Ann", 0);
    expect(vm.winners).toEqual([]);
  });

  it("is confettied for the winners, and never under reduced motion or when nobody scored", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 5);
    const vm = new ResultsViewModel(c.manager);
    expect(vm.confetti).toBe(true);

    vi.stubGlobal("matchMedia", (_query: string) => ({ matches: true }));
    expect(vm.confetti).toBe(false);
    vi.unstubAllGlobals();

    c.state.scoreboard.clear();
    addScore(c, "ann-12345", "Ann", 0);
    expect(vm.confetti).toBe(false);
  });

  it("treats missing state as no confetti", () => {
    const { manager } = connectedClient();
    manager.dispose();
    expect(new ResultsViewModel(manager).confetti).toBe(false);
  });
});
