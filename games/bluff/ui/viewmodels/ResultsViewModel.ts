import { leaders, type PodiumStep, podiumSteps, rankRows } from "@openparty/game-ui";
import { ACTION } from "../../src/actionNames.js";
import type { BluffManager } from "../manager.js";

export interface ScoreRow {
  playerId: string;
  name: string;
  score: number;
  hasLeft: boolean;
  rank: number;
  isMe: boolean;
}

/** One ceremony row: an award, its winners (ties shared) and the figure. */
export interface AwardView {
  id: string;
  title: string;
  winnerNames: string[];
  detail: string;
}

/** The fake of the game: the fake that earned the most votes in a single round. */
export interface BestFakeView {
  text: string;
  authorName: string;
  promptText: string;
  votes: number;
}

/** The final scoreboard, the winner line, the awards and the host's play-again button. */
export class ResultsViewModel {
  constructor(private readonly manager: BluffManager) {}

  get isHost(): boolean {
    return this.manager.isHost;
  }

  /** Seated players first, highest score first, with competition ranks — as the server wrote it. */
  get rows(): ScoreRow[] {
    const state = this.manager.state;
    if (state === undefined) return [];
    return rankRows(
      [...state.scoreboard].map((entry) => ({
        playerId: entry.playerId,
        name: entry.name,
        score: entry.score,
        hasLeft: entry.hasLeft,
        isMe: entry.playerId === this.manager.playerId,
      })),
    );
  }

  /** The top three seated rank groups for the shared podium. */
  get podiumSteps(): PodiumStep<ScoreRow>[] {
    return podiumSteps(this.rows);
  }

  /** The seated rows sharing the best score; empty when nobody scored. */
  get winners(): ScoreRow[] {
    return leaders(this.rows);
  }

  get headline(): string {
    const champs = this.winners;
    const [leader] = champs;
    if (leader === undefined) return "Nobody scored.";
    if (champs.length > 1) return "It's a tie!";
    return `${leader.name} wins with ${leader.score} points!`;
  }

  /** The awards ceremony rows, in ceremony order; empty when none were written. */
  get awards(): AwardView[] {
    return [...(this.manager.state?.awards ?? [])].map((award) => ({
      id: award.id,
      title: award.title,
      winnerNames: [...award.winnerNames],
      detail: award.detail,
    }));
  }

  /** The fake of the game, or `undefined` when none earned votes. */
  get bestFake(): BestFakeView | undefined {
    const best = this.manager.state?.bestFake[0];
    if (best === undefined) return undefined;
    return {
      text: best.text,
      authorName: best.authorName,
      promptText: best.promptText,
      votes: best.votes,
    };
  }

  /** True when the last (sudden-death) round was played — the game went to sudden death. */
  get suddenDeath(): boolean {
    return this.manager.state?.suddenDeath === true;
  }

  /** Whether the user's system prefers reduced motion; absent matchMedia (non-browser) reads as no. */
  get reducedMotion(): boolean {
    return (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  /** Confetti fires for the winner(s), and never under reduced motion or when nobody scored. */
  get confetti(): boolean {
    return !this.reducedMotion && this.winners.length > 0;
  }

  async playAgain(): Promise<void> {
    await this.manager.sendAction(ACTION.PLAY_AGAIN, {});
  }
}
