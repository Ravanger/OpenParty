import type { BotKit, BotStrategy, BotTurn } from "@openparty/bots";
import { ACTION } from "../src/actionNames.js";
import { META } from "../src/meta.js";
import { PHASE } from "../src/phaseNames.js";
import { type BluffOption, BluffState } from "../src/state.js";
import { classifyQuestion, fakeFor, optionScore } from "./fakes.js";

type Turn = BotTurn<BluffState>;

/** Options for the Bluff bot brain; `rng` is shared with the caller's bot, never private per-instance. */
export interface BluffBotOptions {
  /** Random source the fakes and the vote roll draw from; defaults to `Math.random`. */
  rng?: () => number;
}

/** The median of `lengths`; for even counts, the upper of the two middle values. */
function medianOf(lengths: readonly number[]): number {
  const sorted = [...lengths].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] as number;
}

/** The bluff game's bot brain: fakes plausibly, then votes for what fits the question. */
export class BluffBot implements BotStrategy<BluffState> {
  private readonly rng: () => number;

  constructor(options: BluffBotOptions = {}) {
    this.rng = options.rng ?? Math.random;
  }

  play(turn: Turn): void {
    const { state } = turn;
    if (state.phase === PHASE.Writing && !state.progress.get(turn.playerId)) {
      const question = state.promptText;
      const kind = classifyQuestion(question);
      turn.once("fake", () =>
        turn.later("think", () =>
          turn.act(ACTION.SUBMIT_FAKE, { text: fakeFor(kind, question, this.rng) }, "fakes"),
        ),
      );
    }
    if (state.phase === PHASE.Voting) {
      const mine = state.mine.get(turn.playerId)?.myOptionId ?? "";
      const others = [...state.choices].filter((choice) => choice.id !== mine);
      if (others.length === 0) return;
      turn.once("vote", () =>
        turn.later("react", () => {
          const pick = this.choose(others, state.promptText, turn.skill);
          if (pick !== undefined) turn.act(ACTION.CAST_VOTE, { optionId: pick.id }, "votes");
        }),
      );
    }
  }

  /**
   * The option to pick: the best-scoring one at `skill`, or a random one below it. A bot never
   * votes for its own option (it is excluded by the caller).
   */
  private choose(
    others: BluffOption[],
    promptText: string,
    skill: number,
  ): BluffOption | undefined {
    const kind = classifyQuestion(promptText);
    const median = medianOf(others.map((choice) => choice.text.trim().length));
    let best: BluffOption = others[0] as BluffOption;
    let bestScore = optionScore(kind, best.text, median);
    for (let i = 1; i < others.length; ++i) {
      const candidate = others[i] as BluffOption;
      const score = optionScore(kind, candidate.text, median);
      if (score > bestScore) {
        best = candidate;
        bestScore = score;
      }
    }
    if (skill <= 0) return this.randomOf(others);
    if (this.rng() < skill) return best;
    return this.randomOf(others);
  }

  /** A uniformly random eligible option, or `undefined` when it lands past the list. */
  private randomOf(others: BluffOption[]): BluffOption | undefined {
    const index = Math.floor(this.rng() * others.length);
    return others[index];
  }
}

/** The strategy, ready to hand to a `BotPlayer` or a bot table. */
export const bluffBot = (options: BluffBotOptions = {}): BotStrategy<BluffState> =>
  new BluffBot(options);

/** What the bot tables need to play the bluff game. */
export const bluffKit = (): BotKit<BluffState> => ({
  roomName: META.roomName,
  stateClass: BluffState,
  strategy: bluffBot(),
});
