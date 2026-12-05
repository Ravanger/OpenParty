import { fireEvent, render, screen, within } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, FOOL_POINTS, GUESS_POINTS } from "../../src/options.js";
import { contentRatingLine, howToPlaySteps } from "../../ui/howToPlay.js";
import Lobby from "../../ui/screens/Lobby.svelte";
import { addSeat, connectedClient } from "../helpers/client.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function lobby(role: "host" | "player", others = 2) {
  const c = connectedClient({ role, name: "Me" });
  c.state.canStart = others + 1 >= c.state.minPlayers;
  for (let i = 0; i < others; ++i) addSeat(c.state, `friend-${i}-1234`, { name: `Friend ${i}` });
  return c;
}

describe("Waiting room", () => {
  it("shows the players and tells a named guest to wait for the host", () => {
    const c = lobby("player");
    render(Lobby, { manager: c.manager });
    expect(screen.getByText("Friend 0")).toBeInTheDocument();
    expect(screen.getByText("(You)")).toBeInTheDocument();
    expect(screen.getByText(/waiting for the host/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /start/i })).not.toBeInTheDocument();
    expect(screen.queryByText("ABCD", { selector: ".room-code" })).not.toBeInTheDocument();
  });

  it("marks the host, the disconnected and the unnamed, and shows the share link", () => {
    const c = connectedClient({ role: "host" });
    addSeat(c.state, "away-1234", { name: "Away", isConnected: false });
    addSeat(c.state, "new-12345", { name: "", isReady: false });
    render(Lobby, { manager: c.manager });
    expect(screen.getByText("Host")).toBeInTheDocument();
    expect(screen.getByText("(Disconnected)")).toBeInTheDocument();
    expect(screen.getByText("Choosing a name...")).toBeInTheDocument();
    expect(screen.getByText("ABCD", { selector: ".room-code" })).toBeInTheDocument();
    expect(screen.getByText(/\?code=ABCD/)).toBeInTheDocument();
  });

  it("lets the host start once enough players are ready", async () => {
    const short = lobby("host", 0);
    const { unmount } = render(Lobby, { manager: short.manager });
    expect(screen.getByRole("button", { name: /start/i })).toBeDisabled();
    unmount();

    const full = lobby("host", 2);
    render(Lobby, { manager: full.manager });
    await fireEvent.click(screen.getByRole("button", { name: /start/i }));
    expect(full.room.requests).toEqual([{ type: "ACTION", payload: { type: "START_GAME" } }]);
  });

  it("sends the name after typing pauses", async () => {
    vi.useFakeTimers();
    const c = lobby("player");
    render(Lobby, { manager: c.manager });
    const input = screen.getByLabelText("Your name");
    expect(input).toHaveValue("Me");
    await fireEvent.input(input, { target: { value: "Maya" } });
    vi.advanceTimersByTime(300);
    expect(c.room.sent).toEqual([{ type: "SET_NAME", payload: "Maya" }]);
  });

  it("shows why the game ended and lets anyone leave", async () => {
    const c = lobby("player");
    c.state.notice = "The host ended the game.";
    const leave = vi.spyOn(c.manager, "leave").mockResolvedValue();
    render(Lobby, { manager: c.manager });
    expect(screen.getByText("The host ended the game.")).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "Leave game" }));
    expect(leave).toHaveBeenCalledOnce();
  });

  it("shows no notice when nothing ended the game", () => {
    render(Lobby, { manager: lobby("player").manager });
    expect(screen.queryByText(/ended the game/i)).not.toBeInTheDocument();
  });

  it("gives a spectator the room code but no name input", () => {
    const c = connectedClient({ role: "host" });
    c.state.players.delete(c.manager.playerId);
    render(Lobby, { manager: c.manager });
    expect(screen.getByText("ABCD", { selector: ".room-code" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Your name")).not.toBeInTheDocument();
  });
});

describe("Lobby settings", () => {
  it("lets the host tune every option within the schema limits", async () => {
    const c = lobby("host");
    render(Lobby, { manager: c.manager });
    const rounds = screen.getByLabelText("Rounds");
    expect(rounds).toHaveValue(3);
    expect(rounds).toHaveAttribute("min", "1");
    expect(rounds).toHaveAttribute("max", "10");
    expect(screen.getByLabelText("Writing seconds")).toHaveAttribute("min", "10");
    expect(screen.getByLabelText("Writing seconds")).toHaveAttribute("max", "300");
    expect(screen.getByLabelText("Voting seconds")).toHaveAttribute("min", "5");
    expect(screen.getByLabelText("Voting seconds")).toHaveAttribute("max", "120");
    expect(screen.getByLabelText("Reveal seconds")).toHaveAttribute("min", "1");
    expect(screen.getByLabelText("Reveal seconds")).toHaveAttribute("max", "60");
    await fireEvent.input(rounds, { target: { value: "5" } });
    await fireEvent.change(rounds);
    expect(c.room.requests).toContainEqual({
      type: "ACTION",
      payload: { rounds: 5, type: "SET_OPTIONS" },
    });
  });

  it("lets the host pick the filter level", async () => {
    const c = lobby("host");
    render(Lobby, { manager: c.manager });
    const choices = screen.getByRole("group", { name: "Filter level" });
    expect(within(choices).getByRole("button", { name: "moderate" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await fireEvent.click(within(choices).getByRole("button", { name: "strict" }));
    expect(c.room.requests).toContainEqual({
      type: "ACTION",
      payload: { filterLevel: "strict", type: "SET_OPTIONS" },
    });
  });

  it("shows the options read-only to a guest", () => {
    const c = lobby("player");
    render(Lobby, { manager: c.manager });
    expect(screen.getByText("Rounds")).toBeInTheDocument();
    expect(screen.getByText("moderate")).toBeInTheDocument();
    expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();
  });
});

describe("How to play", () => {
  beforeEach(() => {
    // the auto-open is the shared sheet's job (tested in game-ui); pre-mark the seen flag
    // so nothing auto-opens and the button path is what these tests drive.
    localStorage.setItem("bluff.howToPlaySeen", "1");
  });

  it("shows the How to play button and opens the sheet with the four steps", async () => {
    const c = lobby("player");
    render(Lobby, { manager: c.manager });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await fireEvent.click(screen.getByRole("button", { name: "How to play" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Write a lie" })).toBeInTheDocument();

    await fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByRole("heading", { name: "Vote on the truth" })).toBeInTheDocument();
    // the worked example: one truth, two fakes
    expect(screen.getByText("Asia")).toBeInTheDocument();
    expect(screen.getByText("Africa")).toBeInTheDocument();
    expect(screen.getByText("Europe")).toBeInTheDocument();
    expect(screen.getByText("The truth")).toBeInTheDocument();

    await fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByRole("heading", { name: "The reveal" })).toBeInTheDocument();

    await fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByRole("heading", { name: "Scoring" })).toBeInTheDocument();
  });

  it("shows the scoring numbers from the room's options in the sheet", async () => {
    const c = lobby("player");
    c.state.options = JSON.stringify({ rounds: 3, finalRoundMultiplier: 3, perfectBluffBonus: 4 });
    render(Lobby, { manager: c.manager });
    await fireEvent.click(screen.getByRole("button", { name: "How to play" }));
    await fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText(/x3/)).toBeInTheDocument();
    expect(screen.getByText(/\+4/)).toBeInTheDocument();
  });

  it("runs the carousel under the roster on the TV, with no button", () => {
    const c = connectedClient({ role: "host" });
    c.state.players.delete(c.manager.playerId);
    render(Lobby, { manager: c.manager });
    const carousel = screen.getByRole("region", { name: "How to play" });
    expect(within(carousel).getByRole("heading", { name: "Write a lie" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "How to play" })).not.toBeInTheDocument();
  });

  it("shows the content rating line only when the option is present", () => {
    const c = lobby("player");
    render(Lobby, { manager: c.manager });
    expect(screen.queryByText(/content rating:/i)).not.toBeInTheDocument();

    const family = lobby("player");
    family.state.options = JSON.stringify({ rounds: 3, contentRating: "family" });
    render(Lobby, { manager: family.manager });
    expect(screen.getByText(/content rating: family/i)).toBeInTheDocument();
  });
});

/** Step at `index`, throwing if the layout drifts from four steps. */
function stepAt<T extends { title: string; body: string }>(steps: readonly T[], i: number): T {
  const step = steps[i];
  if (step === undefined) throw new Error(`missing step ${i}`);
  return step;
}

describe("howToPlaySteps", () => {
  it("builds the four steps with the constants and default options when state is missing", () => {
    const steps = howToPlaySteps(undefined);
    expect(steps.map((s) => s.title)).toEqual([
      "Write a lie",
      "Vote on the truth",
      "The reveal",
      "Scoring",
    ]);
    expect(stepAt(steps, 1).example).toBeDefined();
    expect(stepAt(steps, 2).body).toContain(`+${GUESS_POINTS}`);
    expect(stepAt(steps, 2).body).toContain(`+${FOOL_POINTS}`);
    expect(stepAt(steps, 3).body).toContain(`x${DEFAULT_OPTIONS.finalRoundMultiplier}`);
    expect(stepAt(steps, 3).body).toContain(`+${DEFAULT_OPTIONS.perfectBluffBonus}`);
  });

  it("falls back to defaults on a missing or broken options payload", () => {
    const c = connectedClient({}, "Lobby");
    c.state.options = "not-json{";
    expect(stepAt(howToPlaySteps(c.state), 3).body).toContain(
      `x${DEFAULT_OPTIONS.finalRoundMultiplier}`,
    );

    c.state.options = JSON.stringify({ rounds: 3, finalRoundMultiplier: 99 });
    expect(stepAt(howToPlaySteps(c.state), 3).body).toContain(
      `x${DEFAULT_OPTIONS.finalRoundMultiplier}`,
    );
  });

  it("reads the scoring options from the room and skips the xN suffix at x1", () => {
    const c = connectedClient({}, "Lobby");
    c.state.options = JSON.stringify({ rounds: 3, finalRoundMultiplier: 3, perfectBluffBonus: 4 });
    const body = stepAt(howToPlaySteps(c.state), 3).body;
    expect(body).toContain("x3");
    expect(body).toContain("+4");

    c.state.options = JSON.stringify({ rounds: 3, finalRoundMultiplier: 1 });
    const single = stepAt(howToPlaySteps(c.state), 3).body;
    expect(single).not.toContain("x1");
  });
});

describe("contentRatingLine", () => {
  it("is empty when the state is missing or the options are broken", () => {
    expect(contentRatingLine(undefined)).toBe("");
    const c = connectedClient({}, "Lobby");
    c.state.options = "not-json{";
    expect(contentRatingLine(c.state)).toBe("");
    c.state.options = JSON.stringify("hello");
    expect(contentRatingLine(c.state)).toBe("");
  });

  it("is empty when the option is absent or invalid", () => {
    const c = connectedClient({}, "Lobby");
    c.state.options = JSON.stringify({ rounds: 3 });
    expect(contentRatingLine(c.state)).toBe("");
    c.state.options = JSON.stringify({ rounds: 3, contentRating: "bogus" });
    expect(contentRatingLine(c.state)).toBe("");
  });

  it("names the rating when the option is present", () => {
    const c = connectedClient({}, "Lobby");
    c.state.options = JSON.stringify({ rounds: 3, contentRating: "family" });
    expect(contentRatingLine(c.state)).toMatch(/content rating: family/i);
    c.state.options = JSON.stringify({ rounds: 3, contentRating: "any" });
    expect(contentRatingLine(c.state)).toMatch(/content rating: any/i);
  });
});
