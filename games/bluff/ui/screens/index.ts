import { LOBBY_PHASE } from "@openparty/shared";
import type { Component } from "svelte";
import { PHASE, type PhaseName } from "../../src/phaseNames.js";
import type { BluffManager } from "../manager.js";
import Lobby from "./Lobby.svelte";
import Results from "./Results.svelte";
import Reveal from "./Reveal.svelte";
import Voting from "./Voting.svelte";
import Writing from "./Writing.svelte";

export type KnownPhase = PhaseName | typeof LOBBY_PHASE;

export interface PhaseScreen {
  component: Component<{ manager: BluffManager }>;
  /** What a player who joined mid-game is told is going on. */
  waitingLabel: string;
  /** Shown for a moment when the room enters the phase; empty for none. */
  banner: string;
}

/** The one place to register every screen: a missing phase is a compile error. */
export const PHASE_SCREENS = {
  [LOBBY_PHASE]: { component: Lobby, waitingLabel: "Waiting in the lobby", banner: "" },
  [PHASE.Writing]: {
    component: Writing,
    waitingLabel: "Everyone is writing a fake answer",
    banner: "LIE!",
  },
  [PHASE.Voting]: {
    component: Voting,
    waitingLabel: "Everyone is voting on the real answer",
    banner: "SPOT THE LIE",
  },
  [PHASE.Reveal]: {
    component: Reveal,
    waitingLabel: "The truth is being revealed",
    banner: "TRUTH!",
  },
  [PHASE.Results]: {
    component: Results,
    waitingLabel: "The results are in",
    banner: "CASE CLOSED",
  },
} satisfies Record<KnownPhase, PhaseScreen>;
