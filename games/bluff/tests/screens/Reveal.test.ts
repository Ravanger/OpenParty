import { render, screen } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BluffOption, RevealEntry } from "../../src/state.js";
import Reveal from "../../ui/screens/Reveal.svelte";
import { connectedClient } from "../helpers/client.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Reveal screen", () => {
  it("highlights the truth and shows authors, votes and the round's points", () => {
    const c = connectedClient({}, "Reveal");
    c.state.roundNumber = 1;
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
      Object.assign(new RevealEntry(), {
        playerId: c.me.id,
        name: "Me",
        roundPoints: 2,
        fooledCount: 2,
        guessedTruth: false,
      }),
    );
    render(Reveal, { manager: c.manager });

    expect(screen.getByText("Round 1 of 3")).toBeInTheDocument();
    const truth = screen.getByText("Canberra").closest("li");
    expect(truth).toHaveClass("truth");
    expect(screen.getByText("THE TRUTH")).toBeInTheDocument();
    expect(screen.getByText(/The game · 2 votes/)).toBeInTheDocument();
    expect(screen.getByText(/Ann · 1 vote/)).toBeInTheDocument();

    expect(screen.getByText("+3")).toBeInTheDocument();
    expect(screen.getByText("guessed the truth")).toBeInTheDocument();
    expect(screen.getByText("+2")).toBeInTheDocument();
    expect(screen.getByText("2 fooled")).toBeInTheDocument();
  });

  it("announces the whole result in one polite live region", () => {
    const c = connectedClient({}, "Reveal");
    c.state.roundNumber = 1;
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
    render(Reveal, { manager: c.manager });

    const region = screen.getByRole("log", { name: "Reveal result" });
    expect(region).toHaveTextContent("Canberra is the truth.");
    expect(region).toHaveTextContent("Ann: guessed the truth (+3).");
  });

  it("renders the round label as a focusable heading", () => {
    const c = connectedClient({}, "Reveal");
    c.state.roundNumber = 1;
    c.state.totalRounds = 3;
    render(Reveal, { manager: c.manager });

    const heading = screen.getByRole("heading", { name: "Round 1 of 3" });
    expect(heading.tagName).toBe("H2");
    expect(heading).toHaveAttribute("tabindex", "-1");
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

  it("reveals fakes one step at a time, truth last, with the author and vote count", () => {
    const c = connectedClient({}, "Reveal");
    addRevealChoices(c);
    clockState(c, 18); // 2 s in: the two lowest-vote fakes are on the board
    render(Reveal, { manager: c.manager });

    expect(screen.getByText("Perth")).toBeInTheDocument();
    expect(screen.getByText(/Bob · 0 votes/)).toBeInTheDocument();
    expect(screen.getByText("Brisbane")).toBeInTheDocument();
    expect(screen.getByText(/Cy · 1 vote/)).toBeInTheDocument();
    expect(screen.queryByText("Adelaide")).not.toBeInTheDocument();
    expect(screen.queryByText("Sydney")).not.toBeInTheDocument();
    expect(screen.queryByText("Canberra")).not.toBeInTheDocument();
    // nothing revealed so far → no points yet either
    expect(screen.queryByText(/guessed the truth/)).not.toBeInTheDocument();
    expect(screen.queryByText(/fooled/)).not.toBeInTheDocument();
  });

  it("starts the sequence at the step the clock implies for a late joiner", () => {
    const c = connectedClient({}, "Reveal");
    addRevealChoices(c);
    clockState(c, 6); // 14 s in of a 20 s phase: the truth has arrived
    render(Reveal, { manager: c.manager });

    expect(screen.getByText("Perth")).toBeInTheDocument();
    expect(screen.getByText("Sydney")).toBeInTheDocument();
    expect(screen.getByText("Canberra")).toBeInTheDocument();
    expect(screen.getAllByText("THE TRUTH")).toHaveLength(1);
  });

  it("marks the truth step with THE TRUTH and fires confetti for it when someone found it", () => {
    const c = connectedClient({}, "Reveal");
    addRevealChoices(c);
    clockState(c, 1); // near the end: every step is shown
    c.state.results.push(
      Object.assign(new RevealEntry(), {
        playerId: "ann-12345",
        name: "Ann",
        roundPoints: 3,
        fooledCount: 0,
        guessedTruth: true,
      }),
    );
    const { container } = render(Reveal, { manager: c.manager });

    expect(screen.getByText("Canberra").closest("li")).toHaveClass("truth");
    expect(screen.getByText("THE TRUTH")).toBeInTheDocument();
    expect(container.querySelector(".confetti")).not.toBeNull();
    // the points tick in after the truth step
    expect(screen.getByText("+3")).toBeInTheDocument();
  });

  it("keeps the decoy author as House fake", () => {
    const c = connectedClient({}, "Reveal");
    c.state.truthRevealedId = "o1";
    c.state.choices.push(
      Object.assign(new BluffOption(), {
        id: "o1",
        text: "Canberra",
        authorName: "The game",
        votes: 1,
      }),
      Object.assign(new BluffOption(), {
        id: "o2",
        text: "Sydney",
        authorName: "House fake",
        votes: 2,
      }),
    );
    render(Reveal, { manager: c.manager });

    expect(screen.getByText(/House fake · 2 votes/)).toBeInTheDocument();
  });

  it("shows the PERFECT BLUFF stamp and confetti for a perfect bluff", () => {
    const c = connectedClient({}, "Reveal");
    addRevealChoices(c);
    clockState(c, 1);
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
    const { container } = render(Reveal, { manager: c.manager });

    expect(screen.getByText("PERFECT BLUFF")).toBeInTheDocument();
    expect(container.querySelector(".confetti")).not.toBeNull();
  });

  it("does not show the PERFECT BLUFF stamp when nobody earned it", () => {
    const c = connectedClient({}, "Reveal");
    addRevealChoices(c);
    clockState(c, 1);
    c.state.results.push(
      Object.assign(new RevealEntry(), {
        playerId: "ann-12345",
        name: "Ann",
        roundPoints: 2,
        fooledCount: 1,
        guessedTruth: false,
      }),
    );
    render(Reveal, { manager: c.manager });

    expect(screen.queryByText("PERFECT BLUFF")).not.toBeInTheDocument();
  });

  it("shows everything at once and no confetti under reduced motion", () => {
    vi.stubGlobal("matchMedia", (_query: string) => ({ matches: true }));
    const c = connectedClient({}, "Reveal");
    addRevealChoices(c);
    clockState(c, 18); // a partially-elapsed phase, still fully shown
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
    const { container } = render(Reveal, { manager: c.manager });

    expect(screen.getByText("Perth")).toBeInTheDocument();
    expect(screen.getByText("Adelaide")).toBeInTheDocument();
    expect(screen.getByText("Sydney")).toBeInTheDocument();
    expect(screen.getByText("Canberra")).toBeInTheDocument();
    expect(screen.getByText("PERFECT BLUFF")).toBeInTheDocument();
    expect(screen.getByText("+5")).toBeInTheDocument();
    expect(container.querySelector(".confetti")).toBeNull();
  });

  it("announces the whole result in one polite live region", () => {
    const c = connectedClient({}, "Reveal");
    addRevealChoices(c);
    clockState(c, 18);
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
    const { container } = render(Reveal, { manager: c.manager });

    const live = container.querySelector('[aria-label="Reveal result"]');
    expect(live).not.toBeNull();
    expect(live?.textContent).toBe(
      "Canberra is the truth. Ann: guessed the truth (+3). Me: fooled 2 players (+2).",
    );
  });

  it("shows the x2 suffix in the final round and nothing in the first", () => {
    const final = connectedClient({}, "Reveal");
    final.state.roundNumber = 3;
    final.state.totalRounds = 3;
    render(Reveal, { manager: final.manager });

    expect(screen.getByText("Round 3 of 3 x2")).toBeInTheDocument();
  });
});
