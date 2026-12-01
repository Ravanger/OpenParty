import type { AwardHistoryEntry } from "./private.js";

/** The best fake in an award history: the one that earned the most votes in a single round. */
export interface BestFakePick {
  /** The round the fake was offered in (1-based). */
  roundNumber: number;
  /** The author's playerId; empty for a house decoy. */
  authorId: string;
  /** The fake's text. */
  text: string;
  /** The round's prompt text. */
  promptText: string;
  /** Votes the fake earned in that round. */
  votes: number;
}

/**
 * Picks the Fake of the game out of the award history: the fake with the most votes in a single
 * round, ties broken in favor of the earliest round (a first-seen fake still wins the same-round
 * tie). A fake that earned zero votes never wins — the record is absent instead. Returns `undefined`
 * when nothing earned any votes.
 */
export function pickBestFake(history: readonly AwardHistoryEntry[]): BestFakePick | undefined {
  let best: BestFakePick | undefined;
  for (const record of history) {
    for (const fake of record.fakes) {
      if (fake.votes <= 0) continue;
      if (
        best === undefined ||
        fake.votes > best.votes ||
        (fake.votes === best.votes && record.roundNumber < best.roundNumber)
      ) {
        best = {
          roundNumber: record.roundNumber,
          authorId: fake.authorId,
          text: fake.text,
          promptText: record.promptText,
          votes: fake.votes,
        };
      }
    }
  }
  return best;
}
