import { PhaseClock, plural, roundLabel } from "@openparty/game-ui";
import type { BluffManager } from "../manager.js";
import { type RevealStep, revealSteps } from "../revealSteps.js";
import { finalRoundSuffix } from "./finalRoundSuffix.js";

export interface RevealChoiceRow {
  id: string;
  text: string;
  authorName: string;
  votes: number;
  isTruth: boolean;
}

export interface RoundResultRow {
  playerId: string;
  name: string;
  roundPoints: number;
  fooledCount: number;
  guessedTruth: boolean;
}

/** The revealed options with their authors and votes, plus who scored this round. */
export class RevealViewModel {
  readonly clock: PhaseClock;

  constructor(private readonly manager: BluffManager) {
    this.clock = new PhaseClock(manager);
  }

  get roundLabel(): string {
    const state = this.manager.state;
    return `${roundLabel(state?.roundNumber ?? 0, state?.totalRounds ?? 0)}${finalRoundSuffix(state)}`;
  }

  get choices(): RevealChoiceRow[] {
    const state = this.manager.state;
    if (state === undefined) return [];
    return [...state.choices].map((choice) => ({
      id: choice.id,
      text: choice.text,
      authorName: choice.authorName,
      votes: choice.votes,
      isTruth: choice.id === state.truthRevealedId,
    }));
  }

  get results(): RoundResultRow[] {
    const state = this.manager.state;
    if (state === undefined) return [];
    return [...state.results].map((entry) => ({
      playerId: entry.playerId,
      name: entry.name,
      roundPoints: entry.roundPoints,
      fooledCount: entry.fooledCount,
      guessedTruth: entry.guessedTruth,
    }));
  }

  /** The options in reveal order: fakes first in ascending vote count (ties keep the server's order), the truth last. */
  get orderedChoices(): RevealChoiceRow[] {
    const state = this.manager.state;
    if (state === undefined) return [];
    const rows = [...state.choices].map((choice) => ({
      id: choice.id,
      text: choice.text,
      authorName: choice.authorName,
      votes: choice.votes,
      isTruth: choice.id === state.truthRevealedId,
    }));
    return [
      ...rows.filter((row) => !row.isTruth).sort((a, b) => a.votes - b.votes),
      ...rows.filter((row) => row.isTruth),
    ];
  }

  /** The staged schedule: one step per option in display order, or empty when there is no phase clock to stage against. */
  get schedule(): RevealStep[] {
    const state = this.manager.state;
    if (state === undefined) return [];
    return revealSteps(this.orderedChoices.length, state.phaseDurationMs);
  }

  /** Whole-second-precision elapsed time inside the phase, derived from the synced clock. */
  get elapsedMs(): number {
    const total = this.clock.totalSeconds;
    if (total <= 0) return 0;
    return Math.max(0, (total - this.clock.secondsLeft) * 1000);
  }

  /** Whether the user's system prefers reduced motion; absent matchMedia (non-browser) reads as no. */
  get reducedMotion(): boolean {
    return (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  /** True when the reveal can and should be staged step by step (a live clock and no reduced motion). */
  get stagingEnabled(): boolean {
    return !this.reducedMotion && this.schedule.length > 0;
  }

  /** How many steps the clock has reached; every step when staging is off or the phase has run out. */
  get visibleCount(): number {
    const total = this.orderedChoices.length;
    if (total === 0) return 0;
    if (!this.stagingEnabled) return total;
    const elapsed = this.elapsedMs;
    return this.schedule.filter((step) => step.startMs <= elapsed).length;
  }

  /** The options shown so far (cumulative: the first N steps stay on the board). */
  get visibleChoices(): RevealChoiceRow[] {
    return this.orderedChoices.slice(0, this.visibleCount);
  }

  /** True once the truth step (the last step) is on the board. */
  get truthStepShown(): boolean {
    const total = this.orderedChoices.length;
    if (total === 0) return false;
    return this.visibleCount >= total;
  }

  /** Points tick in only after the truth step lands. */
  get showPoints(): boolean {
    return this.truthStepShown;
  }

  /** True when any reveal entry is flagged as a perfect bluff. */
  get perfectBluff(): boolean {
    return this.manager.state?.results.some((entry) => entry.perfectBluff) ?? false;
  }

  /** True when somebody found the truth this round. */
  get truthGuessed(): boolean {
    return this.manager.state?.results.some((entry) => entry.guessedTruth) ?? false;
  }

  /** Confetti fires for the truth step, and only when the reveal earned it (a truth found or a perfect bluff), and never under reduced motion. */
  get confetti(): boolean {
    return !this.reducedMotion && this.truthStepShown && (this.perfectBluff || this.truthGuessed);
  }

  /** The whole result in one sentence for the screen-reader live region. */
  get liveSummary(): string {
    const state = this.manager.state;
    if (state === undefined || state.choices.length === 0) return "";
    const truth = [...state.choices].find((choice) => choice.id === state.truthRevealedId);
    const parts: string[] = [];
    if (truth !== undefined) parts.push(`${truth.text} is the truth.`);
    for (const result of state.results) {
      const verdict = result.guessedTruth
        ? "guessed the truth"
        : result.fooledCount > 0
          ? `fooled ${result.fooledCount} ${plural(result.fooledCount, "player")}`
          : "scored nothing";
      const points = result.roundPoints > 0 ? ` (+${result.roundPoints})` : "";
      const perfect = result.perfectBluff ? " — perfect bluff" : "";
      parts.push(`${result.name}: ${verdict}${points}${perfect}.`);
    }
    return parts.join(" ");
  }
}
