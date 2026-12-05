import { ReplayViewer } from "@openparty/game-ui/components";
import { ErrorCode } from "@openparty/shared";
import { fireEvent, render, screen, within } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BluffState } from "../../src/state.js";
import ReplayApp from "../../ui/ReplayApp.svelte";
import { PHASE_SCREENS } from "../../ui/screens/index.js";
import Results from "../../ui/screens/Results.svelte";
import BUNDLE_TEXT from "../fixtures/replay-bundle.json?raw";
import { connectedClient } from "../helpers/client.js";

/** Puts `text` in the file input and fires its change event. */
function openBundle(text: string): void {
  const input = screen.getByLabelText("Open replay bundle");
  Object.defineProperty(input, "files", {
    value: [new File([text], "bundle.json", { type: "application/json" })],
  });
  void fireEvent.change(input);
}

const renderViewer = () =>
  render(ReplayViewer, { screens: PHASE_SCREENS, stateClass: BluffState, title: "Bluff replay" });

/** The viewer's own nav button — the screens' rules carousel renders a same-named button. */
function viewerButton(name: "Next" | "Previous") {
  const footer = document.querySelector("footer.controls") as HTMLElement | null;
  if (footer === null) throw new Error("viewer footer missing");
  return within(footer).getByRole("button", { name });
}

describe("Replay viewer", () => {
  it("renders every phase of a real played game read-only through the game's screens", async () => {
    renderViewer();
    openBundle(BUNDLE_TEXT);

    // Lobby: the four seated players, no input
    expect(await screen.findByText("Ann")).toBeInTheDocument();
    expect(screen.getByText("1 / 5")).toBeInTheDocument();
    for (const name of ["Ann", "Ben", "Cid", "Dee"]) {
      expect(screen.getByText(name)).toBeInTheDocument();
    }
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();

    // Writing: the drawn prompt in the title, the spectator line, no draft box
    await fireEvent.click(viewerButton("Next"));
    expect(
      await screen.findByText("Which fish can climb mangrove trees using its fins?"),
    ).toBeInTheDocument();
    expect(screen.getByText("Watch the fakes come in.")).toBeInTheDocument();

    // Voting: the tv grid lists every option with no author (no leak yet)
    await fireEvent.click(viewerButton("Next"));
    expect(await screen.findByText("Watch the votes land.")).toBeInTheDocument();
    expect(screen.getByText("a confident fake from Cid")).toBeInTheDocument();
    expect(screen.getByText("the mudskipper")).toBeInTheDocument();
    expect(screen.queryByText(/by (Cid|Ann|Ben|Dee)/)).not.toBeInTheDocument();

    // Reveal: the truth chip, the author/vote meta line, the staged results
    await fireEvent.click(viewerButton("Next"));
    expect(await screen.findByText("THE TRUTH")).toBeInTheDocument();
    expect(screen.getByText("the mudskipper")).toBeInTheDocument();
    expect(screen.getByText("Cid · 1 vote")).toBeInTheDocument();

    // Results: headline, ceremony and standings, all read-only
    await fireEvent.click(viewerButton("Next"));
    expect(await screen.findByText("Dee wins with 6 points!")).toBeInTheDocument();
    expect(screen.getByLabelText("Fake of the game")).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Standings" })).toBeInTheDocument();
    expect(screen.getByText("5 / 5")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Export replay" })).not.toBeInTheDocument();
  });

  it("shows a viewer error for a malformed bundle", async () => {
    renderViewer();
    openBundle("not json at all");
    expect(await screen.findByRole("alert")).toHaveTextContent("not valid JSON");
  });

  it("shows a viewer error for a bundle of an unknown version", async () => {
    renderViewer();
    openBundle(JSON.stringify({ bundleVersion: 99, snapshots: [] }));
    expect(await screen.findByRole("alert")).toHaveTextContent("unsupported bundle version");
  });
});

describe("ReplayApp", () => {
  it("mounts the shared viewer with the game's own screens", async () => {
    render(ReplayApp);
    expect(screen.getByText("Bluff replay")).toBeInTheDocument();
    expect(screen.getByLabelText("Open replay bundle")).toBeInTheDocument();
    // Open the real bundle so the viewer reads the screens and state class it was handed
    openBundle(BUNDLE_TEXT);
    expect(await screen.findByText("Ann")).toBeInTheDocument();
  });
});

describe("replay export", () => {
  class TestURL extends URL {
    static createObjectURL = vi.fn((_blob: unknown) => "blob:test");
    static revokeObjectURL = vi.fn((_url: string) => {});
  }

  function clickedAnchors(): HTMLAnchorElement[] {
    const anchors: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      anchors.push(this);
    });
    return anchors;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    TestURL.createObjectURL.mockReset();
    TestURL.revokeObjectURL.mockReset();
  });

  it("lets the host download the bundle as JSON through the shared button", async () => {
    const c = connectedClient({ role: "host" }, "Results");
    c.room.reply = { bundleVersion: 1, name: "Bluff", snapshots: [] };
    const anchors = clickedAnchors();
    vi.stubGlobal("URL", TestURL);
    render(Results, { manager: c.manager });
    await fireEvent.click(screen.getByRole("button", { name: "Export replay" }));
    expect(c.room.requests).toEqual([{ type: "EXPORT_REPLAY", payload: undefined }]);
    expect(TestURL.createObjectURL).toHaveBeenCalledOnce();
    const blob = TestURL.createObjectURL.mock.calls[0]?.[0] as Blob;
    expect(JSON.parse(await blob.text())).toMatchObject({ name: "Bluff" });
    expect(anchors).toHaveLength(1);
    expect(anchors[0]?.download).toBe("bluff-replay.json");
  });

  it("remembers the server's refusal and downloads nothing", async () => {
    const c = connectedClient({ role: "host" }, "Results");
    c.room.reply = {
      ok: false,
      error: { code: ErrorCode.UNAUTHORIZED, message: "only the host can export" },
    };
    const anchors = clickedAnchors();
    vi.stubGlobal("URL", TestURL);
    render(Results, { manager: c.manager });
    await fireEvent.click(screen.getByRole("button", { name: "Export replay" }));
    expect(TestURL.createObjectURL).not.toHaveBeenCalled();
    expect(anchors).toHaveLength(0);
    expect(c.manager.lastServerError).toEqual({
      code: ErrorCode.UNAUTHORIZED,
      message: "only the host can export",
    });
  });

  it("hides the export from non-hosts", () => {
    render(Results, { manager: connectedClient({ role: "player" }, "Results").manager });
    expect(screen.queryByRole("button", { name: "Export replay" })).not.toBeInTheDocument();
  });
});
