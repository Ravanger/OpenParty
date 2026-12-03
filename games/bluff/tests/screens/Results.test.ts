import { fireEvent, render, screen, within } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Award, BestFake, ScoreEntry } from "../../src/state.js";
import Results from "../../ui/screens/Results.svelte";
import { connectedClient } from "../helpers/client.js";

const addScore = (
  c: ReturnType<typeof connectedClient>,
  id: string,
  name: string,
  score: number,
): void => {
  c.state.scoreboard.push(Object.assign(new ScoreEntry(), { playerId: id, name, score }));
};

describe("Results screen — focus", () => {
  it("renders the headline as a focusable heading", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 5);
    render(Results, { manager: c.manager });
    const heading = screen.getByRole("heading", { name: "Ann wins with 5 points!" });
    expect(heading).toHaveAttribute("tabindex", "-1");
  });
});

describe("Results screen", () => {
  const board = () => within(screen.getByRole("list", { name: "Standings" }));

  it("ranks the scoreboard and names the winner", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 5);
    addScore(c, c.me.id, "Me", 3);
    render(Results, { manager: c.manager });

    expect(screen.getByRole("heading", { name: "Ann wins with 5 points!" })).toBeInTheDocument();
    const rows = board().getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("#1");
    expect(rows[0]).toHaveTextContent("Ann");
    expect(rows[0]).toHaveTextContent("5");
    expect(rows[1]).toHaveTextContent("#2");
    expect(rows[1]).toHaveTextContent("Me");
    expect(rows[1]).toHaveTextContent("3");
  });

  it("calls a tie when the top is shared, shares rank one and highlights them all", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 4);
    addScore(c, c.me.id, "Me", 4);
    render(Results, { manager: c.manager });
    expect(screen.getByRole("heading", { name: "It's a tie!" })).toBeInTheDocument();
    const rows = board().getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("#1");
    expect(rows[1]).toHaveTextContent("#1");
    expect(rows[0]).toHaveClass("winner");
    expect(rows[1]).toHaveClass("winner");
  });

  it("skips a rank after a tie", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 5);
    addScore(c, "ben-12345", "Ben", 5);
    addScore(c, c.me.id, "Me", 3);
    render(Results, { manager: c.manager });
    const rows = board().getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("#1");
    expect(rows[1]).toHaveTextContent("#1");
    expect(rows[2]).toHaveTextContent("#3");
    expect(rows[2]).not.toHaveClass("winner");
  });

  it("ranks leavers after seated players and does not highlight them", () => {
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
    render(Results, { manager: c.manager });
    const rows = board().getAllByRole("listitem");
    expect(rows[0]).toHaveClass("winner");
    expect(rows[2]).toHaveTextContent("#3");
    expect(rows[2]).toHaveTextContent("Ben (left)");
    expect(rows[2]).not.toHaveClass("winner");
  });

  it("says nobody scored when all scores are zero, with no winner highlight", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 0);
    addScore(c, c.me.id, "Me", 0);
    render(Results, { manager: c.manager });
    expect(screen.getByRole("heading", { name: "Nobody scored." })).toBeInTheDocument();
    for (const row of board().getAllByRole("listitem")) expect(row).not.toHaveClass("winner");
  });

  it("shows the shared podium for the top three", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 5);
    addScore(c, "ben-12345", "Ben", 3);
    addScore(c, c.me.id, "Me", 1);
    render(Results, { manager: c.manager });
    const podium = screen.getByRole("list", { name: "Podium" });
    expect(within(podium).getByText("Ann")).toBeInTheDocument();
    expect(within(podium).getByText("Ben")).toBeInTheDocument();
    expect(within(podium).getByText("Me")).toBeInTheDocument();
  });

  it("marks leavers and keeps them on the board", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 5);
    const ben = Object.assign(new ScoreEntry(), {
      playerId: "ben-12345",
      name: "Ben",
      score: 1,
      hasLeft: true,
    });
    c.state.scoreboard.push(ben);
    render(Results, { manager: c.manager });
    expect(screen.getByText("Ben (left)")).toBeInTheDocument();
  });

  it("offers play again to the host only", async () => {
    const host = connectedClient({ role: "host" }, "Results");
    addScore(host, "ann-12345", "Ann", 5);
    const { unmount } = render(Results, { manager: host.manager });
    await fireEvent.click(screen.getByRole("button", { name: /play again/i }));
    expect(host.room.requests).toContainEqual({ type: "ACTION", payload: { type: "PLAY_AGAIN" } });
    unmount();

    const guest = connectedClient({}, "Results");
    render(Results, { manager: guest.manager });
    expect(screen.queryByRole("button", { name: /play again/i })).not.toBeInTheDocument();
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

  it("renders the awards as cards with the title, the winners and the figure", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 5);
    addAward(c, "master-bluffer", "Master Bluffer", ["Ann", "Ben"], "7 votes received");
    addAward(c, "bloodhound", "Bloodhound", ["Ann"], "2 truths found");
    render(Results, { manager: c.manager });

    const section = screen.getByLabelText("Awards");
    expect(within(section).getByText("Master Bluffer")).toBeInTheDocument();
    expect(within(section).getByText("Ann & Ben")).toBeInTheDocument();
    expect(within(section).getByText("7 votes received")).toBeInTheDocument();
    expect(within(section).getByText("Bloodhound")).toBeInTheDocument();
    expect(within(section).getByText("Ann")).toBeInTheDocument();
  });

  it("renders no awards section when there are no awards", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 5);
    render(Results, { manager: c.manager });
    expect(screen.queryByLabelText("Awards")).not.toBeInTheDocument();
  });

  it("renders the best fake with the prompt, the fake, its author and its votes", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 5);
    const best = new BestFake();
    best.text = "Canberra";
    best.authorId = "ann-12345";
    best.authorName = "Ann";
    best.promptText = "What is the capital of Australia?";
    best.votes = 3;
    c.state.bestFake.push(best);
    render(Results, { manager: c.manager });

    const card = screen.getByLabelText("Fake of the game");
    expect(within(card).getByText("What is the capital of Australia?")).toBeInTheDocument();
    expect(within(card).getByText("Canberra")).toBeInTheDocument();
    expect(within(card).getByText("by Ann")).toBeInTheDocument();
    expect(within(card).getByText("3 votes")).toBeInTheDocument();
  });

  it("renders the singular vote form for a single-vote fake", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 5);
    const best = new BestFake();
    best.text = "Perth";
    best.authorName = "Ann";
    best.promptText = "What is the capital of Western Australia?";
    best.votes = 1;
    c.state.bestFake.push(best);
    render(Results, { manager: c.manager });
    const card = screen.getByLabelText("Fake of the game");
    expect(within(card).getByText("1 vote")).toBeInTheDocument();
  });

  it("renders no fake of the game when none was written", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 5);
    render(Results, { manager: c.manager });
    expect(screen.queryByLabelText("Fake of the game")).not.toBeInTheDocument();
  });

  it("marks the winners with the sudden-death chip only when the game went to sudden death", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 5);
    addScore(c, c.me.id, "Me", 4);
    render(Results, { manager: c.manager });
    expect(screen.queryByText("Won the sudden death")).not.toBeInTheDocument();

    c.state.suddenDeath = true;
    render(Results, { manager: c.manager });
    expect(screen.getByText("Won the sudden death")).toBeInTheDocument();
  });

  it("marks the shared winners with the sudden-death chip", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 5);
    addScore(c, c.me.id, "Me", 5);
    c.state.suddenDeath = true;
    render(Results, { manager: c.manager });
    expect(screen.getAllByText("Won the sudden death")).toHaveLength(2);
  });
});

describe("confetti and the waiting line", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("fires confetti for the winner(s) and stays silent under reduced motion or with no winner", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 5);
    const { container, unmount } = render(Results, { manager: c.manager });
    expect(container.querySelector(".confetti")).not.toBeNull();
    unmount();

    vi.stubGlobal("matchMedia", (_query: string) => ({ matches: true }));
    const reduced = connectedClient({}, "Results");
    addScore(reduced, "ann-12345", "Ann", 5);
    const { container: reducedContainer, unmount: unmountReduced } = render(Results, {
      manager: reduced.manager,
    });
    expect(reducedContainer.querySelector(".confetti")).toBeNull();
    unmountReduced();
    vi.unstubAllGlobals();

    const zeroed = connectedClient({}, "Results");
    addScore(zeroed, "ann-12345", "Ann", 0);
    const { container: zeroedContainer } = render(Results, { manager: zeroed.manager });
    expect(zeroedContainer.querySelector(".confetti")).toBeNull();
  });

  it("tells the non-host players to wait for the host", () => {
    const guest = connectedClient({}, "Results");
    addScore(guest, "ann-12345", "Ann", 5);
    const { unmount } = render(Results, { manager: guest.manager });
    expect(screen.getByText("Waiting for the host")).toBeInTheDocument();
    unmount();

    const host = connectedClient({ role: "host" }, "Results");
    addScore(host, "ann-12345", "Ann", 5);
    render(Results, { manager: host.manager });
    expect(screen.queryByText("Waiting for the host")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /play again/i })).toBeInTheDocument();
  });
});

describe("TV layout", () => {
  it("lays the podium and the awards out side by side", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 5);
    render(Results, { manager: c.manager });
    expect(ruleCss(/^main\.tv \.results\.[a-z0-9-]+$/)).toMatch(
      /grid-template-columns:\s*1\.2fr\s+1fr/,
    );
  });

  it("spreads the board sections across the height instead of scrolling", () => {
    const c = connectedClient({}, "Results");
    addScore(c, "ann-12345", "Ann", 5);
    render(Results, { manager: c.manager });
    expect(ruleCss(/^main\.tv \.results\.[a-z0-9-]+ \.board:where\(\.[a-z0-9-]+\)$/)).toMatch(
      /justify-content:\s*space-between/,
    ); // the board spreads the awards and the standings across the column height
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
