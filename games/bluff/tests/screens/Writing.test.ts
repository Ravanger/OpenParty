import { fireEvent, render, screen, within } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ANSWER_MAX_LENGTH } from "../../src/actionNames.js";
import Writing from "../../ui/screens/Writing.svelte";
import { addSeat, connectedClient } from "../helpers/client.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

// The shared sheet auto-opens once per browser; pre-mark the seen flag so the reminder
// button path is what these tests drive. Auto-open itself is tested in game-ui.
beforeEach(() => {
  localStorage.setItem("bluff.howToPlaySeen", "1");
});

describe("How to play reminder", () => {
  it("shows a one-line reminder and reopens the sheet from there", async () => {
    const c = connectedClient({}, "Writing");
    render(Writing, { manager: c.manager });
    // one-line reminder in the heading area, with the shared button reopening the sheet
    expect(screen.getByText(/new to the game/i)).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "How to play" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Write a lie" })).toBeInTheDocument();
  });

  it("hides the reminder and the sheet on the TV", () => {
    const c = connectedClient({}, "Writing");
    c.state.players.delete(c.manager.playerId);
    render(Writing, { manager: c.manager });
    expect(screen.queryByRole("button", { name: "How to play" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "How to play" })).not.toBeInTheDocument();
  });
});

describe("Writing screen", () => {
  it("shows the prompt, the round and who has written", () => {
    const c = connectedClient({}, "Writing");
    addSeat(c.state, "ann-12345", { name: "Ann" });
    c.state.promptText = "What is the capital of Australia?";
    c.state.roundNumber = 2;
    c.state.totalRounds = 3;
    c.state.progress.set("ann-12345", true);
    render(Writing, { manager: c.manager });

    expect(
      screen.getByRole("heading", { name: "What is the capital of Australia?" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Round 2 of 3")).toBeInTheDocument();
    const writers = screen.getByLabelText("Writers");
    expect(within(writers).getAllByRole("listitem")).toHaveLength(2);
    const me = screen.getByRole("listitem", { name: /me/i });
    expect(me).toHaveTextContent("0/1");
    expect(within(me).queryByRole("img")).not.toBeInTheDocument();
    const ann = screen.getByRole("listitem", { name: /ann/i });
    expect(ann).toHaveTextContent("1/1");
    expect(within(ann).getByRole("img", { name: "Done" })).toBeInTheDocument();
  });

  it("submits a fake on click and locks it in", async () => {
    const c = connectedClient({}, "Writing");
    render(Writing, { manager: c.manager });
    const box = screen.getByPlaceholderText("Write a fake answer…");
    expect(screen.getByRole("button", { name: /lock it in/i })).toBeDisabled();

    await fireEvent.input(box, { target: { value: "Sydney" } });
    await fireEvent.click(screen.getByRole("button", { name: /lock it in/i }));

    expect(c.room.requests).toContainEqual({
      type: "ACTION",
      payload: { text: "Sydney", type: "SUBMIT_FAKE" },
    });
    await screen.findByText("Sydney");
  });

  it("gives the textarea an accessible name and caps it at the answer limit", () => {
    const c = connectedClient({}, "Writing");
    render(Writing, { manager: c.manager });
    const box = screen.getByLabelText("Your answer");
    expect(box).toHaveAttribute("maxlength", String(ANSWER_MAX_LENGTH));
    expect(screen.getByPlaceholderText("Write a fake answer…")).toBe(box);
  });

  it("keeps the draft and shows the filter's reason after a refusal, then clears on success", async () => {
    const c = connectedClient({}, "Writing");
    render(Writing, { manager: c.manager });
    const box = screen.getByPlaceholderText("Write a fake answer…");
    await fireEvent.input(box, { target: { value: "a rude line" } });
    c.room.reply = {
      ok: false,
      error: { code: "CONTENT_REJECTED", message: "That text was not allowed" },
    };
    await fireEvent.click(screen.getByRole("button", { name: /lock it in/i }));
    await vi.waitFor(() => expect(c.manager.lastServerError?.code).toBe("CONTENT_REJECTED"));
    expect(box).toHaveValue("a rude line");
    expect(screen.getByRole("alert")).toHaveTextContent("That text was not allowed");

    c.room.reply = { ok: true };
    await fireEvent.click(screen.getByRole("button", { name: /lock it in/i }));
    await screen.findByText("a rude line");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("submits on Enter but not on Shift+Enter or other keys", async () => {
    const c = connectedClient({}, "Writing");
    render(Writing, { manager: c.manager });
    const box = screen.getByPlaceholderText("Write a fake answer…");

    await fireEvent.keyDown(box, { key: "Enter" });
    expect(c.room.requests).toEqual([]);

    await fireEvent.input(box, { target: { value: "Sydney" } });

    await fireEvent.keyDown(box, { key: "a" });
    await fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
    expect(c.room.requests).toEqual([]);

    await fireEvent.keyDown(box, { key: "Enter" });
    expect(c.room.requests).toHaveLength(1);
  });

  it("hides the input once the player has written", () => {
    const c = connectedClient({}, "Writing");
    c.state.progress.set(c.me.id, true);
    render(Writing, { manager: c.manager });
    expect(screen.getByText(/your fake is in/i)).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Write a fake answer…")).not.toBeInTheDocument();
  });

  it("shows spectators the board without any input", () => {
    const c = connectedClient({}, "Writing");
    addSeat(c.state, "ann-12345", { name: "Ann" });
    c.state.players.delete(c.manager.playerId);
    render(Writing, { manager: c.manager });
    expect(screen.getByText(/watch the fakes come in/i)).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Write a fake answer…")).not.toBeInTheDocument();
  });
});

/** The cssText of the first style rule whose selector matches `re`. */
function ruleCss(re: RegExp): string {
  for (const sheet of document.styleSheets) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    for (const rule of rules) {
      if (rule instanceof CSSStyleRule && re.test(rule.selectorText)) return rule.cssText;
    }
  }
  throw new Error(`no style rule matching ${re}`);
}

describe("Writing screen — locked in, tip, sudden death and TV", () => {
  it("shows the locked-in fake and no input after a successful submit", async () => {
    const c = connectedClient({}, "Writing");
    render(Writing, { manager: c.manager });
    const box = screen.getByPlaceholderText("Write a fake answer…");
    await fireEvent.input(box, { target: { value: "Sydney" } });
    await fireEvent.click(screen.getByRole("button", { name: /lock it in/i }));

    await screen.findByText("Sydney");
    expect(screen.queryByPlaceholderText("Write a fake answer…")).not.toBeInTheDocument();
    expect(screen.getByText(/now wait for the others/i)).toBeInTheDocument();
  });

  it("shows the remaining-character counter from the DraftBox", async () => {
    const c = connectedClient({}, "Writing");
    render(Writing, { manager: c.manager });
    const box = screen.getByPlaceholderText("Write a fake answer…");
    await fireEvent.input(box, { target: { value: "Ab" } });
    expect(screen.getByText(`${ANSWER_MAX_LENGTH - 2} chars left`)).toBeInTheDocument();
  });

  it("shows a fixed tip on the phone", () => {
    const c = connectedClient({}, "Writing");
    c.state.roundNumber = 1;
    render(Writing, { manager: c.manager });
    expect(screen.getByText("Match the length of a real answer")).toBeInTheDocument();
  });

  it("shows no tip on the TV", () => {
    const c = connectedClient({}, "Writing");
    c.state.roundNumber = 1;
    c.state.players.delete(c.manager.playerId);
    render(Writing, { manager: c.manager });
    expect(screen.queryByText("Match the length of a real answer")).not.toBeInTheDocument();
  });

  it("shows no sudden-death banner in a regular round", () => {
    const c = connectedClient({}, "Writing");
    render(Writing, { manager: c.manager });
    expect(screen.queryByText(/sudden death/i)).not.toBeInTheDocument();
  });

  it("shows the sudden-death banner in the sudden-death round", () => {
    const c = connectedClient({}, "Writing");
    c.state.suddenDeath = true;
    render(Writing, { manager: c.manager });
    expect(screen.getByText(/sudden death/i)).toBeInTheDocument();
  });

  it("renders the prompt large, the timer and per-seat progress on the TV, with no inputs", () => {
    const c = connectedClient({}, "Writing");
    addSeat(c.state, "ann-12345", { name: "Ann" });
    c.state.promptText = "What is the capital of Australia?";
    c.state.roundNumber = 2;
    c.state.totalRounds = 3;
    c.state.serverNow = 1_000_000_000;
    c.state.phaseEndsAt = c.state.serverNow + 30_000;
    c.state.progress.set("ann-12345", true);
    c.state.players.delete(c.manager.playerId);
    render(Writing, { manager: c.manager });

    expect(
      screen.getByRole("heading", { name: "What is the capital of Australia?" }),
    ).toBeInTheDocument();
    // the prompt grows at TV distance
    expect(ruleCss(/^main\.tv \.writing h1/)).toMatch(/font-size:/);
    // the timer is live
    expect(screen.getByText("30")).toBeInTheDocument();
    // one progress row per seated player, done/waiting from state.progress
    const writers = screen.getByLabelText("Writers");
    expect(within(writers).getByRole("listitem", { name: /ann/i })).toHaveTextContent("1/1");
    expect(screen.queryByPlaceholderText("Write a fake answer…")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /lock it in/i })).not.toBeInTheDocument();
  });
});
