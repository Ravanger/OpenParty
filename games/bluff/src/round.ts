import {
  awardPoints,
  composeLeaderboard,
  ensureMine,
  pruneMine,
  required,
  resetMine,
  shuffle,
} from "@openparty/core";
import {
  allHaveVoted,
  allResponded,
  countVoted,
  drawPool,
  entriesFor,
  tallyVotes,
} from "@openparty/core/kits";
import { normalizeAnswer } from "./answers.js";
import { META } from "./meta.js";
import { type AwardHistoryEntry, type BluffContext, FAKE_SLOT } from "./private.js";
import { settleRound } from "./scoring.js";
import { BluffOption, PlayerPrivate, RevealEntry, ScoreEntry } from "./state.js";

/** The lobby notice when a departure drops the room below its minimum. */
export const TOO_FEW_PLAYERS_NOTICE = `Fewer than ${META.minPlayers} players were left, so the game ended.`;

/** A fresh private entry for a player; the create callback every `ensureMine` call site shares. */
export const newPlayerPrivate = (): PlayerPrivate => new PlayerPrivate();

/** Writes the shared rules' results into the synced state. One per hook call; holds no state of its own. */
export class Round {
  constructor(private readonly ctx: BluffContext) {}

  /**
   * Drops the data of players who left for good; a dropped connection is not a departure.
   * A leaver's cast vote is dropped here: votes are settled only from players still present.
   * Authorship is kept in `optionAuthor` (stored at building time), so a leaver's fake
   * option survives and still scores at the reveal for their hasLeft scoreboard row.
   */
  pruneDeparted(): void {
    const { state, priv } = this.ctx;
    const departed = pruneMine(this.ctx, state.mine, [
      ...state.mine.keys(),
      ...state.progress.keys(),
    ]);
    for (const playerId of departed) {
      state.progress.delete(playerId);
      priv.fakes.delete(playerId);
      priv.votes.delete(playerId);
    }
  }

  /** Draws the next unused prompt; the pool wraps around when exhausted. */
  drawPrompt(): void {
    const { items } = drawPool(
      this.ctx.priv.prompts.pool(this.ctx.options.contentRating),
      this.ctx.priv.usedPromptIds,
      1,
    );
    const prompt = required(items[0], "drawn prompt");
    this.ctx.priv.usedPromptIds.add(prompt.id);
    this.ctx.priv.currentPromptId = prompt.id;
    this.ctx.state.promptText = prompt.question;
  }

  startRound(): void {
    const { state, priv } = this.ctx;
    priv.roster.remember(this.ctx);
    if (state.roundNumber === 0) state.totalRounds = this.ctx.options.rounds;
    ++state.roundNumber;
    state.suddenDeath = state.roundNumber > state.totalRounds;
    priv.clearRound();
    if (state.suddenDeath) {
      const seated = [...state.scoreboard].filter((row) => !row.hasLeft);
      const top = Math.max(...seated.map((row) => row.score));
      for (const row of seated) {
        if (row.score === top) priv.contenders.add(row.playerId);
      }
    }
    state.choices.clear();
    state.truthRevealedId = "";
    state.votesCast = 0;
    state.votesExpected = 0;
    state.progress.clear();
    state.results.clear();
    resetMine(this.ctx, state.mine);
    this.drawPrompt();
  }

  activeIds(): string[] {
    return this.ctx.activePlayers().map((p) => p.id);
  }

  /** One slot per active player, all for the fake answer. */
  slots(): Map<string, readonly string[]> {
    return new Map(this.activeIds().map((id) => [id, [FAKE_SLOT]]));
  }

  /** One slot per seated, ready, active player, connected or not, all for the fake answer. */
  seatedSlots(): Map<string, readonly string[]> {
    return new Map(
      this.ctx
        .players()
        .filter((p) => p.isActive && p.isReady)
        .map((p) => [p.id, [FAKE_SLOT]]),
    );
  }

  writingComplete(): boolean {
    return allResponded(this.slots(), this.ctx.priv.fakes, new Set(this.activeIds()));
  }

  /**
   * True when the round has at least one playable fake option: a submitted one, or a house
   * decoy worth topping up with (`houseDecoys` on and the prompt offers one that collides
   * with nothing on the board).
   */
  canPlay(): boolean {
    if (this.ctx.priv.fakes.size > 0) return true;
    if (!this.ctx.options.houseDecoys) return false;
    const prompt = this.ctx.priv.prompts.byId(this.ctx.priv.currentPromptId);
    if (!prompt) return false;
    const used = new Set([
      normalizeAnswer(prompt.truth),
      ...(prompt.aliases ?? []).map(normalizeAnswer),
    ]);
    return (prompt.decoys ?? []).some((decoy) => !used.has(normalizeAnswer(decoy)));
  }

  /**
   * Shuffles the truth with every submitted fake plus, when `houseDecoys` is on and the round
   * is thin, decoys from the prompt's own list (reaching three fakes, skipping any that
   * collide with the truth, an alias or another fake after normalization). Decoys have no
   * author and are tracked in `decoyOptionIds`. Reveals each player's own option privately.
   */
  buildOptions(): void {
    const { state, priv } = this.ctx;
    const prompt = required(priv.prompts.byId(priv.currentPromptId), "current prompt");
    const fakes: { text: string; authorId: string; decoy?: boolean }[] = [];
    for (const entry of entriesFor(FAKE_SLOT, this.seatedSlots(), priv.fakes)) {
      if (entry.text !== undefined) fakes.push({ text: entry.text, authorId: entry.playerId });
    }
    const used = new Set([
      normalizeAnswer(prompt.truth),
      ...(prompt.aliases ?? []).map(normalizeAnswer),
      ...fakes.map((fake) => normalizeAnswer(fake.text)),
    ]);
    const room = 3 - fakes.length;
    if (this.ctx.options.houseDecoys && room > 0) {
      let added = 0;
      for (const decoy of prompt.decoys ?? []) {
        if (added >= room) break;
        const normalized = normalizeAnswer(decoy);
        if (used.has(normalized)) continue;
        used.add(normalized);
        fakes.push({ text: decoy, authorId: "", decoy: true });
        ++added;
      }
    }
    const raw = [...fakes, { text: prompt.truth, authorId: "" }];
    for (const entry of shuffle(raw, this.ctx.rng)) {
      const id = this.ctx.newId();
      priv.optionAuthor.set(id, entry.authorId);
      if (entry.decoy) {
        priv.decoyOptionIds.add(id);
      } else if (entry.authorId === "") {
        priv.truthOptionId = id;
      }
      state.choices.push(Object.assign(new BluffOption(), { id, text: entry.text }));
    }
    for (const playerId of this.activeIds()) {
      const own = state.choices.find((o) => priv.optionAuthor.get(o.id) === playerId);
      ensureMine(this.ctx, state.mine, playerId, newPlayerPrivate).myOptionId = own?.id ?? "";
    }
  }

  syncVoting(): void {
    const ids = this.activeIds();
    this.ctx.state.votesExpected = ids.length;
    this.ctx.state.votesCast = countVoted(ids, this.ctx.priv.votes);
  }

  votingComplete(): boolean {
    return allHaveVoted(this.activeIds(), this.ctx.priv.votes);
  }

  /** Reveals the truth and authorship, settles the round's points and writes the scoreboard. */
  writeReveal(): void {
    const { state, priv } = this.ctx;
    priv.roster.remember(this.ctx);
    const counts = tallyVotes([...priv.votes.keys()], priv.votes);
    for (const option of state.choices) {
      option.votes = counts.get(option.id) ?? 0;
      const authorId = required(priv.optionAuthor.get(option.id), "option author");
      option.authorName = priv.decoyOptionIds.has(option.id)
        ? "House fake"
        : authorId === ""
          ? "The game"
          : priv.roster.nameOf(this.ctx, authorId);
    }
    state.truthRevealedId = priv.truthOptionId;
    state.results.clear();
    for (const award of settleRound(priv.votes, priv.truthOptionId, priv.optionAuthor, {
      roundNumber: state.roundNumber,
      totalRounds: state.totalRounds,
      finalRoundMultiplier: this.ctx.options.finalRoundMultiplier,
      perfectBluffBonus: this.ctx.options.perfectBluffBonus,
    })) {
      // In the sudden-death round only the contenders' points count.
      if (priv.contenders.size > 0 && !priv.contenders.has(award.playerId)) continue;
      awardPoints(priv.scores, award.playerId, award.points);
      state.results.push(
        Object.assign(new RevealEntry(), {
          playerId: award.playerId,
          name: priv.roster.nameOf(this.ctx, award.playerId),
          roundPoints: award.points,
          fooledCount: award.fooledCount,
          guessedTruth: award.guessedTruth,
          perfectBluff: award.perfectBluff,
        }),
      );
    }
    this.recordAwardHistory();
    this.writeScoreboard();
  }

  /** Records the round in the award accumulator: the fakes offered (truth excluded) and who voted for what. */
  private recordAwardHistory(): void {
    const { state, priv } = this.ctx;
    const fakes: AwardHistoryEntry["fakes"] = [];
    for (const option of state.choices) {
      if (option.id === priv.truthOptionId) continue;
      fakes.push({
        authorId: required(priv.optionAuthor.get(option.id), "option author"),
        text: option.text,
        votes: option.votes,
      });
    }
    const truthVoters: string[] = [];
    const fakeVoters: string[] = [];
    for (const [voterId, optionId] of priv.votes) {
      if (optionId === priv.truthOptionId) truthVoters.push(voterId);
      else fakeVoters.push(voterId);
    }
    priv.awardHistory.push({
      roundNumber: state.roundNumber,
      promptText: state.promptText,
      fakes,
      truthVoters,
      fakeVoters,
    });
  }

  writeScoreboard(): void {
    const { state, priv } = this.ctx;
    priv.roster.remember(this.ctx);
    const seated = this.ctx.players();
    const rows = composeLeaderboard({
      scores: priv.scores,
      seatedNames: new Map(seated.map((p) => [p.id, p.name])),
      rememberedNames: priv.roster.rememberedNames,
      ids: priv.roster.participantIds,
    });
    state.scoreboard.clear();
    for (const row of rows) {
      state.scoreboard.push(
        Object.assign(new ScoreEntry(), {
          playerId: row.playerId,
          name: row.name,
          score: row.score,
          hasLeft: row.hasLeft,
        }),
      );
    }
  }

  /** Clears everything for a fresh game after returning to the lobby. */
  clearGame(): void {
    const { state } = this.ctx;
    this.ctx.priv.clearGame();
    resetMine(this.ctx, state.mine);
    state.awards.clear();
    state.bestFake.clear();
    state.promptText = "";
    state.roundNumber = 0;
    state.totalRounds = this.ctx.options.rounds;
    state.choices.clear();
    state.truthRevealedId = "";
    state.votesCast = 0;
    state.votesExpected = 0;
    state.progress.clear();
    state.results.clear();
    state.scoreboard.clear();
    state.suddenDeath = false;
  }
}
