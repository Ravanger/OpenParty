import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FOOL_POINTS, GUESS_POINTS } from "../../src/options.js";
import { settleRound } from "../../src/scoring.js";

const TRUTH = "truth-option";
const SEED = 20260115;

/** One legal round: one fake per player, plus the truth, and a vote for every player. */
interface Round {
  /** voterId -> optionId (truth or another player's fake). */
  votes: Map<string, string>;
  /** optionId -> author playerId (empty for the truth). */
  optionAuthor: Map<string, string>;
  players: readonly string[];
}

const fakeId = (author: string): string => `fake-${author}`;

const round = fc.integer({ min: 2, max: 6 }).chain((playerCount) => {
  const players = Array.from({ length: playerCount }, (_, i) => `player-${i + 1}`);
  return fc
    .tuple(
      ...players.map((voter) =>
        fc.constantFrom(TRUTH, ...players.filter((p) => p !== voter).map((p) => fakeId(p))),
      ),
    )
    .map((choices) => {
      const votes = new Map<string, string>();
      for (const [index, voter] of players.entries()) {
        const optionId = choices[index];
        if (optionId === undefined) throw new Error("generator made an invalid vote");
        votes.set(voter, optionId);
      }
      const optionAuthor = new Map<string, string>([[TRUTH, ""]]);
      for (const player of players) optionAuthor.set(fakeId(player), player);
      return { votes, optionAuthor, players } satisfies Round;
    });
});

describe("settleRound properties", () => {
  it("total points equal GUESS_POINTS * truthVotes + FOOL_POINTS * fakeVotes, and no award is misattributed", () => {
    fc.assert(
      fc.property(round, ({ votes, optionAuthor, players }) => {
        // Sanity: the generated input is exactly what the server would accept.
        for (const [voter, optionId] of votes) {
          expect(votes.get(voter)).toBe(optionId);
          if (optionId === TRUTH) continue;
          const author = optionAuthor.get(optionId);
          expect(author).toBeDefined();
          expect(author).not.toBe("");
          expect(author).not.toBe(voter);
        }

        const awards = settleRound(votes, TRUTH, optionAuthor);

        const truthVotes = [...votes.values()].filter((id) => id === TRUTH).length;
        const fakeVotes = [...votes.values()].filter((id) => id !== TRUTH).length;
        const total = awards.reduce((sum, award) => sum + award.points, 0);
        expect(total).toBe(GUESS_POINTS * truthVotes + FOOL_POINTS * fakeVotes);

        const truthVotesBy = new Map<string, number>();
        const fakeVotesBy = new Map<string, number>();
        for (const [voter, optionId] of votes) {
          if (optionId === TRUTH) {
            truthVotesBy.set(voter, (truthVotesBy.get(voter) ?? 0) + 1);
          } else {
            const author = optionAuthor.get(optionId) as string;
            fakeVotesBy.set(author, (fakeVotesBy.get(author) ?? 0) + 1);
          }
        }
        const expected = new Map<string, number>();
        for (const player of players) {
          const own = (truthVotesBy.get(player) ?? 0) * GUESS_POINTS;
          const fooled = (fakeVotesBy.get(player) ?? 0) * FOOL_POINTS;
          if (own + fooled > 0) expected.set(player, own + fooled);
        }
        // Every award is accounted for by the player's own actions: truth votes they cast
        // plus the votes other players cast for their fake. Nothing comes from voting for
        // their own option, which is impossible for a player in this input domain.
        expect(new Map(awards.map((award) => [award.playerId, award.points]))).toEqual(expected);
      }),
      { numRuns: 300, seed: SEED },
    );
  });
});
