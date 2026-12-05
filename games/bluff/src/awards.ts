import { getActionLog, required } from "@openparty/core";
import { type AwardDefinition, computeAwards } from "@openparty/core/awards";
import { ACTION } from "./actionNames.js";
import { pickBestFake } from "./bestFake.js";
import { PHASE } from "./phaseNames.js";
import type { BluffContext, BluffPrivate } from "./private.js";
import { Award, BestFake } from "./state.js";

/** "Master Bluffer": most fooled votes received across the game; a player fooled in several rounds counts each time. */
export const masterBluffer = (priv: BluffPrivate): AwardDefinition => ({
  id: "master-bluffer",
  title: "Master Bluffer",
  reduce() {
    const scores = new Map<string, number>();
    for (const record of priv.awardHistory) {
      for (const fake of record.fakes) {
        if (fake.authorId === "") continue;
        scores.set(fake.authorId, (scores.get(fake.authorId) ?? 0) + fake.votes);
      }
    }
    for (const [playerId, score] of [...scores]) {
      if (score <= 0) scores.delete(playerId);
    }
    return scores;
  },
});

/** "Bloodhound": the most truths found across the game. */
export const bloodhound = (priv: BluffPrivate): AwardDefinition => ({
  id: "bloodhound",
  title: "Bloodhound",
  reduce() {
    const scores = new Map<string, number>();
    for (const record of priv.awardHistory) {
      for (const voterId of record.truthVoters) {
        scores.set(voterId, (scores.get(voterId) ?? 0) + 1);
      }
    }
    return scores;
  },
});

/** "Easy Mark": most votes cast for a fake (people who fell for others' lies the most); only players with at least two such votes qualify. */
export const easyMark = (priv: BluffPrivate): AwardDefinition => ({
  id: "easy-mark",
  title: "Easy Mark",
  reduce() {
    const scores = new Map<string, number>();
    for (const record of priv.awardHistory) {
      for (const voterId of record.fakeVoters) {
        scores.set(voterId, (scores.get(voterId) ?? 0) + 1);
      }
    }
    for (const [playerId, score] of [...scores]) {
      if (score < 2) scores.delete(playerId);
    }
    return scores;
  },
});

/** "Quick Fibber": the smallest enter-to-SUBMIT_FAKE time delta, log-based. */
export const quickFibber: AwardDefinition = {
  id: "quick-fibber",
  title: "Quick Fibber",
  higherIsBetter: false,
  reduce(entries) {
    const scores = new Map<string, number>();
    let windowStart: number | undefined;
    for (const entry of entries) {
      if (entry.kind === "enter" && entry.phase === PHASE.Writing) {
        windowStart = entry.t;
        continue;
      }
      if (
        entry.kind !== "action" ||
        entry.actionType !== ACTION.SUBMIT_FAKE ||
        entry.senderId === undefined
      ) {
        continue;
      }
      if (windowStart === undefined) continue;
      const delta = entry.t - windowStart;
      const previous = scores.get(entry.senderId);
      if (previous === undefined || delta < previous) scores.set(entry.senderId, delta);
    }
    return scores;
  },
};

const formatMs = (ms: number): string => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

const votesReceived = (votes: number): string => `${votes} vote${votes === 1 ? "" : "s"} received`;
const truthsFound = (count: number): string => `${count} truth${count === 1 ? "" : "s"} found`;
const fakeVotes = (count: number): string => `${count} votes cast for a fake`;

/** Computes the declared awards from the session's log and writes them to `state.awards`. */
export function writeAwards(ctx: BluffContext): void {
  const log = required(getActionLog(ctx.priv), "action log");
  const state = ctx.state;
  const priv = ctx.priv;
  state.awards.clear();
  const nameOf = (playerId: string): string => priv.roster.nameOf(ctx, playerId);
  const ceremony: Array<{ def: AwardDefinition; detail: (score: number) => string }> = [
    { def: masterBluffer(priv), detail: votesReceived },
    { def: bloodhound(priv), detail: truthsFound },
    { def: easyMark(priv), detail: fakeVotes },
    { def: quickFibber, detail: formatMs },
  ];
  for (const { def, detail } of ceremony) {
    const result = required(computeAwards(log, [def])[0], "award result");
    if (result.winners.length === 0) continue;
    const winnerId = required(result.winners[0], "winner");
    const score = required(result.scores.get(winnerId), "winning score");
    const award = new Award();
    award.id = result.id;
    award.title = result.title;
    for (const name of result.winners.map(nameOf)) award.winnerNames.push(name);
    award.detail = detail(score);
    state.awards.push(award);
  }
}

/** Writes the Fake of the game (zero or one record) into `state.bestFake`. */
export function writeBestFake(ctx: BluffContext): void {
  const state = ctx.state;
  state.bestFake.clear();
  const pick = pickBestFake(ctx.priv.awardHistory);
  if (pick === undefined) return;
  const record = new BestFake();
  record.text = pick.text;
  record.authorId = pick.authorId;
  record.authorName =
    pick.authorId === "" ? "House fake" : ctx.priv.roster.nameOf(ctx, pick.authorId);
  record.promptText = pick.promptText;
  record.votes = pick.votes;
  state.bestFake.push(record);
}
