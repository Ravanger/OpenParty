import { fireEvent, render, screen, within } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BluffOption, PlayerPrivate } from "../../src/state.js";
import Voting from "../../ui/screens/Voting.svelte";
import { connectedClient } from "../helpers/client.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

const addChoice = (c: ReturnType<typeof connectedClient>, id: string, text: string): void => {
  c.state.choices.push(Object.assign(new BluffOption(), { id, text }));
};

const addChoiceWithAuthor = (
  c: ReturnType<typeof connectedClient>,
  id: string,
  text: string,
  authorName: string,
): void => {
  c.state.choices.push(Object.assign(new BluffOption(), { id, text, authorName }));
};

describe("Voting screen — announcement and chip", () => {
  it("announces the vote in one polite message, not on every tally tick", () => {
    const c = connectedClient({}, "Voting");
    addChoice(c, "o1", "Canberra");
    addChoice(c, "o2", "Sydney");
    c.state.mine.set(
      c.me.id,
      Object.assign(new PlayerPrivate(), { myOptionId: "o1", myVote: "o2" }),
    );
    c.state.votesCast = 3;
    c.state.votesExpected = 4;
    const { container } = render(Voting, { manager: c.manager });

    const lockedIn = screen.getByText(/your vote is locked in/i);
    expect(lockedIn).toHaveAttribute("role", "status");
    const tally = screen.getByText("3/4 votes in");
    expect(tally).not.toHaveAttribute("role", "status");
    expect(tally).not.toHaveAttribute("aria-live");
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
  });

  it("leaves the TV running tally out of the live regions", () => {
    const c = connectedClient({}, "Voting");
    addChoiceWithAuthor(c, "o1", "Canberra", "The game");
    addChoice(c, "o2", "Sydney");
    c.state.votesCast = 2;
    c.state.votesExpected = 4;
    c.state.players.delete(c.manager.playerId);
    const { container } = render(Voting, { manager: c.manager });

    const tally = screen.getByText("2/4 votes in");
    expect(tally).not.toHaveAttribute("role", "status");
    expect(tally).not.toHaveAttribute("aria-live");
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(0);
  });

  it("gives the own option a screen-reader description instead of a bare chip", () => {
    const c = connectedClient({}, "Voting");
    addChoice(c, "o1", "Canberra");
    addChoice(c, "o2", "Sydney");
    c.state.mine.set(c.me.id, Object.assign(new PlayerPrivate(), { myOptionId: "o1" }));
    render(Voting, { manager: c.manager });

    const own = screen.getByRole("button", { name: /canberra/i });
    const chip = within(own).getByText("yours");
    expect(chip).toHaveAttribute("aria-hidden", "true");
    expect(within(own).getByText("This is your own")).toBeInTheDocument();
  });
});

describe("Voting screen", () => {
  it("lists every choice and marks the player's own", () => {
    const c = connectedClient({}, "Voting");
    c.state.promptText = "What is the capital of Australia?";
    addChoice(c, "o1", "Canberra");
    addChoice(c, "o2", "Sydney");
    c.state.mine.set(c.me.id, Object.assign(new PlayerPrivate(), { myOptionId: "o1" }));
    render(Voting, { manager: c.manager });

    expect(
      screen.getByRole("heading", { name: "What is the capital of Australia?" }),
    ).toBeInTheDocument();
    const own = screen.getByRole("button", { name: /canberra/i });
    expect(own).toBeDisabled();
    expect(own).toHaveTextContent("yours");
    expect(screen.getByRole("button", { name: /sydney/i })).toBeEnabled();
  });

  it("casts a vote", async () => {
    const c = connectedClient({}, "Voting");
    addChoice(c, "o1", "Canberra");
    addChoice(c, "o2", "Sydney");
    render(Voting, { manager: c.manager });

    await fireEvent.click(screen.getByRole("button", { name: /sydney/i }));

    expect(c.room.requests).toContainEqual({
      type: "ACTION",
      payload: { optionId: "o2", type: "CAST_VOTE" },
    });
  });

  it("keeps the choices visible after a vote with the pick marked", () => {
    const c = connectedClient({}, "Voting");
    addChoice(c, "o1", "Canberra");
    addChoice(c, "o2", "Sydney");
    c.state.mine.set(
      c.me.id,
      Object.assign(new PlayerPrivate(), { myOptionId: "o1", myVote: "o2" }),
    );
    render(Voting, { manager: c.manager });

    const picked = screen.getByRole("button", { name: /sydney/i });
    expect(picked).toHaveAttribute("aria-pressed", "true");
    expect(picked).toBeDisabled();
    expect(screen.getByRole("button", { name: /canberra/i })).toBeDisabled();
  });

  it("shows the running vote count", () => {
    const c = connectedClient({}, "Voting");
    addChoice(c, "o1", "Canberra");
    c.state.votesCast = 2;
    c.state.votesExpected = 4;
    render(Voting, { manager: c.manager });
    expect(screen.getByText("2/4 votes in")).toBeInTheDocument();
  });

  it("gives every option a letter badge, A, B, C and the rest", () => {
    const c = connectedClient({}, "Voting");
    addChoice(c, "o1", "Canberra");
    addChoice(c, "o2", "Sydney");
    addChoice(c, "o3", "Perth");
    render(Voting, { manager: c.manager });

    for (const [text, letter] of [
      ["Canberra", "A"],
      ["Sydney", "B"],
      ["Perth", "C"],
    ] as const) {
      const button = screen.getByRole("button", { name: new RegExp(text, "i") });
      expect(within(button).getByText(letter)).toBeInTheDocument();
    }
  });

  it("shows the locked-in line once the vote is cast", () => {
    const c = connectedClient({}, "Voting");
    addChoice(c, "o1", "Canberra");
    addChoice(c, "o2", "Sydney");
    c.state.mine.set(
      c.me.id,
      Object.assign(new PlayerPrivate(), { myOptionId: "o1", myVote: "o2" }),
    );
    render(Voting, { manager: c.manager });

    expect(screen.getByText(/your vote is locked in/i)).toBeInTheDocument();
  });

  it("does not render any author name before the reveal", () => {
    const c = connectedClient({}, "Voting");
    addChoiceWithAuthor(c, "o1", "Canberra", "The game");
    addChoiceWithAuthor(c, "o2", "Sydney", "Ann");
    const { container } = render(Voting, { manager: c.manager });

    expect(container.textContent).not.toContain("Ann");
    expect(container.textContent).not.toContain("The game");
  });

  it("shows the TV with an empty grid and a zeroed meter before any options exist", () => {
    const c = connectedClient({}, "Voting");
    c.state.players.delete(c.manager.playerId);
    render(Voting, { manager: c.manager });

    const items = screen.queryAllByRole("listitem");
    expect(items).toHaveLength(0);
    const meter = screen.getByRole("progressbar", { name: /votes in/i });
    expect(meter).toHaveAttribute("aria-valuenow", "0");
    expect(meter).toHaveAttribute("aria-valuemax", "0");
    expect(meter.querySelector(".meter-fill")).toHaveStyle({ width: "0%" });
  });

  it("shows the TV grid with letters, no buttons and a count-only meter", () => {
    const c = connectedClient({}, "Voting");
    addChoiceWithAuthor(c, "o1", "Canberra", "The game");
    addChoiceWithAuthor(c, "o2", "Sydney", "Ann");
    addChoiceWithAuthor(c, "o3", "Perth", "Bea");
    c.state.votesCast = 2;
    c.state.votesExpected = 4;
    c.state.players.delete(c.manager.playerId);
    const { container } = render(Voting, { manager: c.manager });

    expect(screen.getByText(/watch the votes land/i)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent("A");
    expect(items[0]).toHaveTextContent("Canberra");
    expect(items[1]).toHaveTextContent("B");
    expect(items[2]).toHaveTextContent("C");
    // the big grid is styled large
    expect(ruleCss(/^\.tv-words\./)).toMatch(/font-size:/);
    // count-only: a single progressbar with the cast/expected values, no per-player badges
    const meter = screen.getByRole("progressbar", { name: /votes in/i });
    expect(meter).toHaveAttribute("aria-valuenow", "2");
    expect(meter).toHaveAttribute("aria-valuemax", "4");
    expect(meter).toHaveAttribute("aria-valuemin", "0");
    expect(screen.getByText("2/4 votes in")).toBeInTheDocument();
    // no authorship leaks on the TV either
    expect(container.textContent).not.toContain("Ann");
    expect(container.textContent).not.toContain("The game");
    expect(container.textContent).not.toContain("Bea");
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
