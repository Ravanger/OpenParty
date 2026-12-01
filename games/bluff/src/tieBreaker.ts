/** The scoreboard row fields the sudden-death decision needs. */
export interface SuddenDeathRow {
  playerId: string;
  score: number;
  hasLeft: boolean;
}

/**
 * Whether the final regular round needs an extra sudden-death round: the seated leaders tied at the top.
 * Leavers are ignored (a departed player is not a contender), and the round is never needed once
 * a sudden-death round has been played (its caller's contract: one play at most, then a shared win).
 * Only the final regular round can trigger it — a sudden-death round ends the game.
 */
export function needsSuddenDeath(
  scoreboard: readonly SuddenDeathRow[],
  roundNumber: number,
  totalRounds: number,
  suddenDeathPlayed: boolean,
): boolean {
  if (suddenDeathPlayed) return false;
  if (roundNumber !== totalRounds) return false;
  const seated = scoreboard.filter((row) => !row.hasLeft);
  const top = Math.max(...seated.map((row) => row.score));
  return seated.filter((row) => row.score === top).length > 1;
}
