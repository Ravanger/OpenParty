import { fireEvent, render, screen } from "@testing-library/svelte";
import { flushSync } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ScoreEntry } from "../src/state.js";
import App from "../ui/App.svelte";
import JoinNextRound from "../ui/screens/JoinNextRound.svelte";
import { addSeat, connectedClient } from "./helpers/client.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("App", () => {
  it("shows the welcome screen until a room is joined", () => {
    const { manager } = connectedClient();
    manager.dispose();
    render(App, { manager });
    expect(screen.getByRole("button", { name: /host game/i })).toBeInTheDocument();
  });

  it("follows the room from the lobby through the phases as patches arrive", () => {
    const c = connectedClient({ role: "host" });
    addSeat(c.state, "ann-12345");
    c.state.canStart = true;
    render(App, { manager: c.manager });

    expect(screen.getByText("ABCD", { selector: ".room-chip" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /start/i })).toBeEnabled();

    c.state.phase = "Writing";
    c.state.promptText = "What is the capital of Australia?";
    c.patch();
    flushSync();
    expect(
      screen.getByRole("heading", { name: "What is the capital of Australia?" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /lock it in/i })).toBeDisabled();

    c.state.phase = "Mystery";
    c.patch();
    flushSync();
    expect(screen.getByText(/connecting to game server/i)).toBeInTheDocument();
  });

  it("moves focus to the reveal heading when the phase changes to Reveal", () => {
    const c = connectedClient({ role: "host" });
    addSeat(c.state, "ann-12345");
    c.state.canStart = true;
    render(App, { manager: c.manager });

    c.state.phase = "Writing";
    c.patch();
    flushSync();

    c.state.phase = "Reveal";
    c.state.roundNumber = 1;
    c.state.totalRounds = 3;
    c.patch();
    flushSync();

    const heading = screen.getByRole("heading", { name: "Round 1 of 3" });
    expect(document.activeElement).toBe(heading);
  });

  it("shows a waiting screen to a late joiner", () => {
    const c = connectedClient({ isActive: false }, "Writing");
    render(App, { manager: c.manager });
    expect(screen.getByRole("heading", { name: /you'll join the next game/i })).toBeInTheDocument();
    expect(screen.getByText("Everyone is writing a fake answer.")).toBeInTheDocument();
  });

  it("tells a late joiner to wait when the phase is unknown", () => {
    const c = connectedClient({ isActive: false }, "Mystery");
    render(App, { manager: c.manager });
    expect(screen.getByRole("heading", { name: /you'll join the next game/i })).toBeInTheDocument();
    expect(screen.getByText("Mystery.")).toBeInTheDocument();
  });

  it("renders the waiting screen before any room state arrives", () => {
    const { manager } = connectedClient();
    manager.dispose();
    render(JoinNextRound, { manager });
    expect(screen.getByRole("heading", { name: /you'll join the next game/i })).toBeInTheDocument();
    expect(screen.getByText("Waiting in the lobby.")).toBeInTheDocument();
  });

  it("asks an unnamed late joiner to pick a name and sends it", async () => {
    vi.useFakeTimers();
    const c = connectedClient({ isActive: false, isReady: false, name: "" }, "Writing");
    render(App, { manager: c.manager });
    expect(screen.getByRole("heading", { name: "Pick a name to join" })).toBeInTheDocument();
    await fireEvent.input(screen.getByLabelText("Your name"), { target: { value: "Maya" } });
    vi.advanceTimersByTime(300);
    expect(c.room.sent).toEqual([{ type: "SET_NAME", payload: "Maya" }]);
  });

  it("offers the host end-game in play phases but not on results", async () => {
    const c = connectedClient({ role: "host" }, "Writing");
    render(App, { manager: c.manager });
    await fireEvent.click(screen.getByRole("button", { name: "Game menu" }));
    expect(screen.getByRole("button", { name: "End game" })).toBeInTheDocument();

    c.state.phase = "Results";
    c.patch();
    flushSync();
    expect(screen.queryByRole("button", { name: "End game" })).not.toBeInTheDocument();
  });

  it("lets anyone leave from the menu", async () => {
    const c = connectedClient({}, "Writing");
    render(App, { manager: c.manager });
    await fireEvent.click(screen.getByRole("button", { name: "Game menu" }));
    const leave = vi.spyOn(c.manager, "leave").mockResolvedValue();
    await fireEvent.click(screen.getByRole("button", { name: "Leave game" }));
    expect(leave).toHaveBeenCalledOnce();
  });

  it("shows exactly one leave button in the lobby", () => {
    const c = connectedClient({ role: "host" });
    render(App, { manager: c.manager });
    expect(screen.getAllByRole("button", { name: /leave/i })).toHaveLength(1);
  });

  it("dims the game while reconnecting and restores it", () => {
    const c = connectedClient({ role: "host" }, "Writing");
    const { container } = render(App, { manager: c.manager });
    c.room.dropConnection();
    flushSync();
    expect(screen.getByRole("status")).toHaveTextContent(/reconnecting/i);
    expect(container.querySelector<HTMLElement>(".game-view")?.inert).toBe(true);

    c.room.reconnected();
    flushSync();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(container.querySelector<HTMLElement>(".game-view")?.inert).toBe(false);
  });

  it("renders a TV display for a seatless client", () => {
    const c = connectedClient({}, "Writing");
    addSeat(c.state, "ann-12345", { name: "Ann" });
    c.state.promptText = "What is the capital of Australia?";
    c.state.players.delete(c.manager.playerId);
    render(App, { manager: c.manager });
    expect(document.querySelector("main")).toHaveClass("tv");
    expect(screen.getByText("What is the capital of Australia?")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /lock it in/i })).not.toBeInTheDocument();
  });

  it("shows a dismissible toast for server errors", () => {
    const c = connectedClient({}, "Writing");
    render(App, { manager: c.manager });
    c.room.push("ERROR", { code: "NOT_ALLOWED", message: "No fakes around" });
    flushSync();
    expect(screen.getByRole("alert")).toHaveTextContent("No fakes around");
    const dismiss = vi.spyOn(c.manager, "dismissError");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(dismiss).toHaveBeenCalledOnce();
  });

  it("flashes the phase banner when entering a phase", () => {
    const c = connectedClient({ role: "host" });
    render(App, { manager: c.manager });
    expect(document.querySelector(".phase-banner")).not.toBeInTheDocument();

    c.state.phase = "Writing";
    c.patch();
    flushSync();
    expect(screen.getByText("LIE!", { selector: ".phase-banner span" })).toBeInTheDocument();
  });
});

describe("accessibility", () => {
  it("announces the phase banner in a persistent polite live region", () => {
    const c = connectedClient({}, "Lobby");
    const { container } = render(App, { manager: c.manager });

    const region = container.querySelector('[role="log"][aria-live="polite"]');
    expect(region).toBeInTheDocument();
    expect(region).toHaveTextContent("");

    c.state.phase = "Writing";
    c.state.promptText = "What is the capital of Australia?";
    c.patch();
    flushSync();
    expect(region).toHaveTextContent("LIE!");

    c.state.phase = "Voting";
    c.patch();
    flushSync();
    expect(region).toHaveTextContent("SPOT THE LIE");
  });

  it("does not move focus on the initial mount", () => {
    const c = connectedClient({}, "Writing");
    c.state.promptText = "What is the capital of Australia?";
    render(App, { manager: c.manager });
    expect(
      screen.getByRole("heading", { name: "What is the capital of Australia?" }),
    ).toBeInTheDocument();
    expect(document.activeElement).not.toBe(
      screen.getByRole("heading", { name: "What is the capital of Australia?" }),
    );
  });

  it("moves focus to the new screen's heading when the phase changes", () => {
    const c = connectedClient({ role: "host" });
    addSeat(c.state, "ann-12345");
    render(App, { manager: c.manager });

    c.state.phase = "Writing";
    c.state.promptText = "What is the capital of Australia?";
    c.patch();
    flushSync();
    expect(
      screen.getByRole("heading", { name: "What is the capital of Australia?" }),
    ).toHaveFocus();

    c.state.phase = "Voting";
    c.patch();
    flushSync();
    expect(
      screen.getByRole("heading", { name: "What is the capital of Australia?" }),
    ).toHaveFocus();

    c.state.phase = "Reveal";
    c.state.roundNumber = 1;
    c.state.totalRounds = 3;
    c.patch();
    flushSync();
    expect(screen.getByRole("heading", { name: "Round 1 of 3" })).toHaveFocus();

    c.state.phase = "Results";
    c.state.scoreboard.push(
      Object.assign(new ScoreEntry(), { playerId: "ann-12345", name: "Ann", score: 5 }),
    );
    c.patch();
    flushSync();
    expect(screen.getByRole("heading", { name: "Ann wins with 5 points!" })).toHaveFocus();
  });

  it("keeps the focus of a form field that mounted for the screen", () => {
    const c = connectedClient({ isActive: true, isReady: false, name: "" }, "Voting");
    render(App, { manager: c.manager });

    c.me.isActive = false;
    c.patch();
    flushSync();

    const nameInput = screen.getByLabelText("Your name");
    expect(nameInput).toHaveFocus();
    expect(screen.getByRole("heading", { name: /pick a name/i })).not.toHaveFocus();
  });
});
