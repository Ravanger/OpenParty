import { render, screen } from "@testing-library/svelte";
import { flushSync } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BluffOption, PlayerPrivate, ScoreEntry } from "../src/state.js";
import App from "../ui/App.svelte";
import { addSeat, connectedClient } from "./helpers/client.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * The whole App driven through each phase by a `StubRoom`: Lobby -> Writing -> Voting -> Reveal
 * -> Results, with the right screen on screen at every step.
 */
describe("the App over a StubRoom", () => {
  it("routes from the lobby to the writing, voting, reveal and results screens", () => {
    const c = connectedClient({ role: "host" });
    addSeat(c.state, "ann-12345", { name: "Ann" });
    c.state.canStart = true;
    render(App, { manager: c.manager });

    // Lobby: the waiting room, with the room code and the host's start button.
    expect(screen.getByText("ABCD", { selector: ".room-code" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /start/i })).toBeEnabled();

    // Writing: the prompt is the screen's heading.
    c.state.phase = "Writing";
    c.state.promptText = "What is the capital of Australia?";
    c.state.roundNumber = 1;
    c.state.totalRounds = 3;
    c.patch();
    flushSync();
    expect(
      screen.getByRole("heading", { name: "What is the capital of Australia?" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /lock it in/i })).toBeInTheDocument();

    // Voting: the prompt stays the heading; the choices render from state.
    c.state.phase = "Voting";
    c.state.choices.push(
      Object.assign(new BluffOption(), { id: "o1", text: "Canberra" }),
      Object.assign(new BluffOption(), { id: "o2", text: "Sydney" }),
    );
    c.state.votesCast = 0;
    c.state.votesExpected = 3;
    c.state.mine.set(c.me.id, Object.assign(new PlayerPrivate(), { myOptionId: "o2" }));
    c.patch();
    flushSync();
    expect(
      screen.getByRole("heading", { name: "What is the capital of Australia?" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /canberra/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /sydney/i })).toBeInTheDocument();

    // Reveal: the round label is the heading, the truth and the points show.
    c.state.phase = "Reveal";
    c.state.truthRevealedId = "o1";
    const [truthChoice, fakeChoice] = [...c.state.choices];
    expect(truthChoice && fakeChoice).toBeDefined();
    if (truthChoice && fakeChoice) {
      truthChoice.authorName = "The game";
      truthChoice.votes = 2;
      fakeChoice.authorName = "Ann";
      fakeChoice.votes = 1;
    }
    c.patch();
    flushSync();
    expect(screen.getByRole("heading", { name: "Round 1 of 3" })).toBeInTheDocument();
    expect(screen.getByText("THE TRUTH")).toBeInTheDocument();

    // Results: the winner headline and the standings.
    c.state.phase = "Results";
    c.state.scoreboard.push(
      Object.assign(new ScoreEntry(), { playerId: "ann-12345", name: "Ann", score: 5 }),
      Object.assign(new ScoreEntry(), { playerId: c.me.id, name: "Me", score: 2 }),
    );
    c.patch();
    flushSync();
    expect(screen.getByRole("heading", { name: "Ann wins with 5 points!" })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Standings" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /play again/i })).toBeInTheDocument();

    // Back to the lobby: the waiting room again.
    c.state.phase = "Lobby";
    c.state.scoreboard.clear();
    c.state.choices.clear();
    c.patch();
    flushSync();
    expect(screen.getByText("ABCD", { selector: ".room-code" })).toBeInTheDocument();
  });
});
