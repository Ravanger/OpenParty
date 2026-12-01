import { afterEach, describe, expect, it, vi } from "vitest";
import { BluffOption, RevealEntry } from "../../src/state.js";
import { revealSteps } from "../../ui/revealSteps.js";
import { RevealViewModel } from "../../ui/viewmodels/RevealViewModel.js";
import { connectedClient } from "../helpers/client.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("revealSteps schedule", () => {
  it("is empty without options or a clock", () => {
    expect(revealSteps(0, 20_000)).toEqual([]);
    expect(revealSteps(4, 0)).toEqual([]);
  });

  it("gives 1.2 s steps when the whole sequence fits the phase", () => {
    const steps = revealSteps(5, 20_000);
    expect(steps).toHaveLength(5);
    for (const [index, step] of steps.entries()) {
      expect(step.index).toBe(index);
      expect(step.durationMs).toBe(1200);
      expect(step.startMs).toBe(index * 1200);
    }
  });

  it("keeps 1.2 s steps when the sequence fits exactly", () => {
    const steps = revealSteps(4, 4 * 1200);
    for (const step of steps) expect(step.durationMs).toBe(1200);
  });

  it("shares the time evenly when the sequence does not fit", () => {
    const steps = revealSteps(5, 1_000);
    expect(steps).toHaveLength(5);
    for (const [index, step] of steps.entries()) {
      expect(step.durationMs).toBe(200);
      expect(step.startMs).toBe(index * 200);
    }
    // the last step ends exactly at the phase end: it is never cut off
    const last = steps.at(-1);
    expect(last).toBeDefined();
    if (last === undefined) return;
    expect(last.startMs + last.durationMs).toBe(1_000);
  });

  it("still produces a schedule for a one-second phase", () => {
    const steps = revealSteps(5, 1);
    expect(steps).toHaveLength(5);
    const last = steps.at(-1);
    expect(last).toBeDefined();
    if (last === undefined) return;
    expect(last.startMs + last.durationMs).toBeCloseTo(1, 5);
  });
});

describe("RevealViewModel", () => {
  it("falls back to empty values before any state arrives", () => {
    const { manager } = connectedClient();
    manager.dispose();
    const vm = new RevealViewModel(manager);
    expect(vm.roundLabel).toBe("Round 0 of 0");
    expect(vm.choices).toEqual([]);
    expect(vm.results).toEqual([]);
    expect(vm.clock.secondsLeft).toBe(0);
    expect(vm.clock.totalSeconds).toBe(0);
    expect(vm.orderedChoices).toEqual([]);
    expect(vm.schedule).toEqual([]);
    expect(vm.elapsedMs).toBe(0);
    expect(vm.visibleCount).toBe(0);
    expect(vm.visibleChoices).toEqual([]);
    expect(vm.truthStepShown).toBe(false);
    expect(vm.showPoints).toBe(false);
    expect(vm.perfectBluff).toBe(false);
    expect(vm.truthGuessed).toBe(false);
    expect(vm.confetti).toBe(false);
    expect(vm.liveSummary).toBe("");
  });

  it("summarizes nothing when there is no reveal to show yet", () => {
    const c = connectedClient({}, "Reveal");
    const vm = new RevealViewModel(c.manager);

    expect(vm.liveSummary).toBe("");
    expect(vm.orderedChoices).toEqual([]);
    expect(vm.visibleCount).toBe(0);
  });

  it("shows every choice with its author, votes and the truth mark", () => {
    const c = connectedClient({}, "Reveal");
    c.state.roundNumber = 2;
    c.state.totalRounds = 3;
    c.state.truthRevealedId = "o1";
    c.state.choices.push(
      Object.assign(new BluffOption(), {
        id: "o1",
        text: "Canberra",
        authorName: "The game",
        votes: 2,
      }),
      Object.assign(new BluffOption(), { id: "o2", text: "Sydney", authorName: "Ann", votes: 1 }),
    );
    c.state.results.push(
      Object.assign(new RevealEntry(), {
        playerId: "ann-12345",
        name: "Ann",
        roundPoints: 3,
        fooledCount: 0,
        guessedTruth: true,
      }),
    );
    const vm = new RevealViewModel(c.manager);

    expect(vm.roundLabel).toBe("Round 2 of 3");
    expect(vm.choices).toEqual([
      { id: "o1", text: "Canberra", authorName: "The game", votes: 2, isTruth: true },
      { id: "o2", text: "Sydney", authorName: "Ann", votes: 1, isTruth: false },
    ]);
    expect(vm.results).toEqual([
      { playerId: "ann-12345", name: "Ann", roundPoints: 3, fooledCount: 0, guessedTruth: true },
    ]);
  });

  const addRevealChoices = (c: ReturnType<typeof connectedClient>): void => {
    c.state.truthRevealedId = "o1";
    c.state.choices.push(
      Object.assign(new BluffOption(), {
        id: "o1",
        text: "Canberra",
        authorName: "The game",
        votes: 2,
      }),
      Object.assign(new BluffOption(), { id: "o2", text: "Sydney", authorName: "Ann", votes: 2 }),
      Object.assign(new BluffOption(), { id: "o3", text: "Perth", authorName: "Bob", votes: 0 }),
      Object.assign(new BluffOption(), { id: "o4", text: "Brisbane", authorName: "Cy", votes: 1 }),
      Object.assign(new BluffOption(), { id: "o5", text: "Adelaide", authorName: "Dee", votes: 1 }),
    );
  };

  const clockState = (
    c: ReturnType<typeof connectedClient>,
    secondsLeft: number,
    durationMs = 20_000,
  ): void => {
    c.state.serverNow = 1_000_000_000;
    c.state.phaseEndsAt = c.state.serverNow + secondsLeft * 1000;
    c.state.phaseDurationMs = durationMs;
  };

  it("orders fakes by votes ascending with the truth last", () => {
    const c = connectedClient({}, "Reveal");
    addRevealChoices(c);
    const vm = new RevealViewModel(c.manager);

    expect(vm.orderedChoices.map((choice) => choice.id)).toEqual([
      "o3", // Perth, 0 votes
      "o4", // Brisbane, 1 vote
      "o5", // Adelaide, 1 vote (ties keep the original order)
      "o2", // Sydney, 2 votes
      "o1", // Canberra, the truth
    ]);
  });

  it("shows only the steps the clock has reached for a late joiner", () => {
    const c = connectedClient({}, "Reveal");
    addRevealChoices(c);
    clockState(c, 18); // 20 s phase, 2 s elapsed
    const vm = new RevealViewModel(c.manager);

    expect(vm.visibleCount).toBe(2);
    expect(vm.visibleChoices.map((choice) => choice.id)).toEqual(["o3", "o4"]);
    expect(vm.truthStepShown).toBe(false);
    expect(vm.showPoints).toBe(false);
  });

  it("shows every step once the phase has run out", () => {
    const c = connectedClient({}, "Reveal");
    addRevealChoices(c);
    clockState(c, 0); // the phase has expired
    const vm = new RevealViewModel(c.manager);

    expect(vm.visibleCount).toBe(5);
    expect(vm.visibleChoices).toHaveLength(5);
    expect(vm.truthStepShown).toBe(true);
    expect(vm.showPoints).toBe(true);
  });

  it("shows everything at once when there is no clock to stage against", () => {
    const c = connectedClient({}, "Reveal");
    addRevealChoices(c);
    const vm = new RevealViewModel(c.manager);

    expect(vm.stagingEnabled).toBe(false);
    expect(vm.visibleCount).toBe(5);
    expect(vm.showPoints).toBe(true);
  });

  it("shows everything at once under reduced motion", () => {
    vi.stubGlobal("matchMedia", (_query: string) => ({ matches: true }));
    const c = connectedClient({}, "Reveal");
    addRevealChoices(c);
    clockState(c, 18);
    const vm = new RevealViewModel(c.manager);

    expect(vm.reducedMotion).toBe(true);
    expect(vm.stagingEnabled).toBe(false);
    expect(vm.visibleCount).toBe(5);
    expect(vm.showPoints).toBe(true);
  });

  it("shares the time evenly when the sequence does not fit the phase", () => {
    const c = connectedClient({}, "Reveal");
    addRevealChoices(c);
    clockState(c, 0, 1_000); // one second phase: the five steps compress to 200 ms each
    const vm = new RevealViewModel(c.manager);

    expect(vm.schedule.map((step) => step.durationMs)).toEqual([200, 200, 200, 200, 200]);
    expect(vm.visibleCount).toBe(5);
  });

  it("fires confetti only for the truth step, and only when a result earned it", () => {
    const c = connectedClient({}, "Reveal");
    addRevealChoices(c);
    clockState(c, 18);
    const vm = new RevealViewModel(c.manager);
    expect(vm.confetti).toBe(false); // the truth step has not arrived yet

    c.state.phaseEndsAt = c.state.serverNow + 500;
    c.state.results.push(
      Object.assign(new RevealEntry(), {
        playerId: "ann-12345",
        name: "Ann",
        roundPoints: 3,
        fooledCount: 0,
        guessedTruth: true,
      }),
    );
    expect(vm.truthStepShown).toBe(true);
    expect(vm.confetti).toBe(true);
  });

  it("fires confetti for a perfect bluff even when nobody guessed the truth", () => {
    const c = connectedClient({}, "Reveal");
    addRevealChoices(c);
    clockState(c, 0);
    c.state.results.push(
      Object.assign(new RevealEntry(), {
        playerId: "ann-12345",
        name: "Ann",
        roundPoints: 5,
        fooledCount: 3,
        guessedTruth: false,
        perfectBluff: true,
      }),
    );
    const vm = new RevealViewModel(c.manager);

    expect(vm.perfectBluff).toBe(true);
    expect(vm.truthGuessed).toBe(false);
    expect(vm.confetti).toBe(true);
  });

  it("never fires confetti under reduced motion", () => {
    vi.stubGlobal("matchMedia", (_query: string) => ({ matches: true }));
    const c = connectedClient({}, "Reveal");
    addRevealChoices(c);
    clockState(c, 0);
    c.state.results.push(
      Object.assign(new RevealEntry(), {
        playerId: "ann-12345",
        name: "Ann",
        roundPoints: 5,
        fooledCount: 3,
        guessedTruth: true,
        perfectBluff: true,
      }),
    );
    const vm = new RevealViewModel(c.manager);

    expect(vm.truthStepShown).toBe(true);
    expect(vm.confetti).toBe(false);
  });

  it("summarizes the whole result for the live region", () => {
    const c = connectedClient({}, "Reveal");
    addRevealChoices(c);
    c.state.results.push(
      Object.assign(new RevealEntry(), {
        playerId: "ann-12345",
        name: "Ann",
        roundPoints: 3,
        fooledCount: 1,
        guessedTruth: true,
      }),
      Object.assign(new RevealEntry(), {
        playerId: c.me.id,
        name: "Me",
        roundPoints: 2,
        fooledCount: 2,
        guessedTruth: false,
      }),
    );
    const vm = new RevealViewModel(c.manager);

    expect(vm.liveSummary).toBe(
      "Canberra is the truth. Ann: guessed the truth (+3). Me: fooled 2 players (+2).",
    );
  });

  it("summarizes a result with no truth, no fooled votes and no points", () => {
    const c = connectedClient({}, "Reveal");
    c.state.choices.push(
      Object.assign(new BluffOption(), {
        id: "o1",
        text: "Canberra",
        authorName: "The game",
        votes: 0,
      }),
    );
    c.state.truthRevealedId = "nobody";
    c.state.results.push(
      Object.assign(new RevealEntry(), {
        playerId: "ann-12345",
        name: "Ann",
        roundPoints: 0,
        fooledCount: 0,
        guessedTruth: false,
      }),
    );
    const vm = new RevealViewModel(c.manager);

    expect(vm.liveSummary).toBe("Ann: scored nothing.");
  });

  it("summarizes a perfect bluff in the live region", () => {
    const c = connectedClient({}, "Reveal");
    addRevealChoices(c);
    c.state.results.push(
      Object.assign(new RevealEntry(), {
        playerId: "ann-12345",
        name: "Ann",
        roundPoints: 5,
        fooledCount: 3,
        guessedTruth: false,
        perfectBluff: true,
      }),
    );
    const vm = new RevealViewModel(c.manager);

    expect(vm.liveSummary).toBe(
      "Canberra is the truth. Ann: fooled 3 players (+5) — perfect bluff.",
    );
  });

  it("renders the final-round x2 suffix on the label", () => {
    const c = connectedClient({}, "Reveal");
    c.state.roundNumber = 3;
    c.state.totalRounds = 3;
    const vm = new RevealViewModel(c.manager);
    expect(vm.roundLabel).toBe("Round 3 of 3 x2");
  });
});
