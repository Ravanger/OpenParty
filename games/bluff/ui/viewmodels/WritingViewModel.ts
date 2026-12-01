import { PhaseClock, type ProgressRow, roundLabel } from "@openparty/game-ui";
import { ErrorCode } from "@openparty/shared";
import { ACTION } from "../../src/actionNames.js";
import type { BluffManager } from "../manager.js";
import { finalRoundSuffix } from "./finalRoundSuffix.js";

/** The fixed one-line tips shown on the Writing screen, rotated by round. */
export const WRITING_TIPS: readonly [string, string, string, string] = [
  "Match the length of a real answer",
  "Sound sure of yourself",
  "Use a real-sounding number or name",
  "Keep it boring: weird stands out",
];

/** The prompt, who has written, the server's clock and the submit action. */
export class WritingViewModel {
  readonly clock: PhaseClock;

  constructor(private readonly manager: BluffManager) {
    this.clock = new PhaseClock(manager);
  }

  get prompt(): string {
    return this.manager.state?.promptText ?? "";
  }

  get roundLabel(): string {
    const state = this.manager.state;
    return `${roundLabel(state?.roundNumber ?? 0, state?.totalRounds ?? 0)}${finalRoundSuffix(state)}`;
  }

  /** One row per seated player, in seat order, for the writers strip. */
  get rows(): ProgressRow[] {
    const state = this.manager.state;
    if (state === undefined) return [];
    return [...state.players.values()].map((seat) => {
      const done = state.progress.get(seat.id) === true;
      return {
        playerId: seat.id,
        name: seat.name,
        answered: done ? 1 : 0,
        expected: 1,
        done,
        typing: false,
        isMe: seat.id === this.manager.playerId,
      };
    });
  }

  get myDone(): boolean {
    return this.manager.state?.progress.get(this.manager.playerId) === true;
  }

  /** The current round's one-line tip, rotating through the fixed list. */
  get tip(): string {
    const round = Math.max(this.manager.state?.roundNumber ?? 1, 1);
    switch ((round - 1) % WRITING_TIPS.length) {
      case 0:
        return WRITING_TIPS[0];
      case 1:
        return WRITING_TIPS[1];
      case 2:
        return WRITING_TIPS[2];
      default:
        return WRITING_TIPS[3];
    }
  }

  /** True when the round in progress is the sudden-death round. */
  get suddenDeath(): boolean {
    return this.manager.state?.suddenDeath === true;
  }

  /** The text filter's refusal for the last rejected fake; empty when there is none to show. */
  get rejectionReason(): string {
    const error = this.manager.lastServerError;
    return error?.code === ErrorCode.CONTENT_REJECTED ? error.message : "";
  }

  /** Sends the fake answer; resolves `true` when the server accepts it, clearing a previous filter refusal. */
  async submit(text: string): Promise<boolean> {
    const result = await this.manager.sendAction(ACTION.SUBMIT_FAKE, { text });
    if (!result.ok) return false;
    // The rejection is answered: clear the reason and the toast it drove.
    this.manager.dismissError();
    return true;
  }
}
