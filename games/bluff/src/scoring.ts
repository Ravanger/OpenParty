export const GUESS_POINTS = 2;
export const FOOL_POINTS = 1;

/** One player's take from a single round of bluffing. */
export interface RoundAward {
  playerId: string;
  points: number;
  fooledCount: number;
  guessedTruth: boolean;
  /** True when this player authored a fake that every eligible voter picked (the perfect-bluff condition). */
  perfectBluff: boolean;
}

/** Options for {@link settleRound}: the round number, total rounds, the final-round multiplier and the perfect-bluff bonus. */
export interface SettleRoundOptions {
  /** The round number; the multiplier applies only to the last regular round (`roundNumber === totalRounds`). */
  roundNumber?: number;
  /** The game's round count; sudden-death rounds (`roundNumber > totalRounds`) never get the multiplier. */
  totalRounds?: number;
  /** Multiplier applied to every award in the final round (default 1: no change). */
  finalRoundMultiplier?: number;
  /** Flat bonus added to the author of a perfect bluff (default 0: no bonus). */
  perfectBluffBonus?: number;
}

const awardFor = (awards: Map<string, RoundAward>, playerId: string): RoundAward => {
  let award = awards.get(playerId);
  if (award === undefined) {
    award = { playerId, points: 0, fooledCount: 0, guessedTruth: false, perfectBluff: false };
    awards.set(playerId, award);
  }
  return award;
};

/**
 * Awards for one round of bluffing: each voter who picked the truth gets {@link GUESS_POINTS},
 * and a fake's author gets {@link FOOL_POINTS} per vote that landed on it. A fake every
 * eligible voter (everyone but its author, who cannot pick their own fake) chose earns its
 * author the perfect-bluff bonus on top. Every award in the final round is multiplied by
 * `finalRoundMultiplier` (sudden-death rounds never are). One entry per player who earned
 * points, in first-encounter order, so the same votes settle identically.
 */
export function settleRound(
  votes: ReadonlyMap<string, string>,
  truthOptionId: string,
  optionAuthor: ReadonlyMap<string, string>,
  opts: SettleRoundOptions = {},
): RoundAward[] {
  const {
    roundNumber = 0,
    totalRounds = 0,
    finalRoundMultiplier = 1,
    perfectBluffBonus = 0,
  } = opts;
  const awards = new Map<string, RoundAward>();
  for (const [voterId, optionId] of votes) {
    if (optionId === truthOptionId) {
      const award = awardFor(awards, voterId);
      award.points += GUESS_POINTS;
      award.guessedTruth = true;
      continue;
    }
    const authorId = optionAuthor.get(optionId) ?? "";
    if (authorId === "") continue;
    const award = awardFor(awards, authorId);
    award.points += FOOL_POINTS;
    award.fooledCount += 1;
  }
  for (const [optionId, authorId] of optionAuthor) {
    if (authorId === "") continue;
    const eligible = [...votes.keys()].filter((id) => id !== authorId);
    if (eligible.length < 3) continue;
    if (!eligible.every((id) => votes.get(id) === optionId)) continue;
    const award = awardFor(awards, authorId);
    award.perfectBluff = true;
    award.points += perfectBluffBonus;
  }
  if (roundNumber > 0 && roundNumber === totalRounds && finalRoundMultiplier > 1) {
    for (const award of awards.values()) award.points *= finalRoundMultiplier;
  }
  return [...awards.values()];
}
