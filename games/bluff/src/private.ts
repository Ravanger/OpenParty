import type { GameContext, PhaseDefinition } from "@openparty/core";
import { RosterLedger } from "@openparty/core";
import type { PromptRepository } from "./content/PromptRepository.js";
import type { BluffOptions } from "./options.js";
import type { BluffState } from "./state.js";

export type BluffContext = GameContext<BluffState, BluffPrivate, BluffOptions>;
export type BluffPhase = PhaseDefinition<BluffState, BluffPrivate, BluffOptions>;

/** One round of the award history, written by the reveal: the fakes the round offered and who voted for what. */
export interface AwardHistoryEntry {
  /** The round the entry was written in (1-based). */
  roundNumber: number;
  /** The round's prompt text, for the Fake of the game record. */
  promptText: string;
  /** One entry per fake option; a house decoy carries an empty authorId. */
  fakes: { authorId: string; text: string; votes: number }[];
  /** Players who picked the truth this round. */
  truthVoters: string[];
  /** Players who picked any fake this round. */
  fakeVoters: string[];
}

/** The one slot every author fills in the Writing phase; the kit's Responses shape is playerId -> slot -> text. */
export const FAKE_SLOT = "fake";

/** Server-only game state: content, fakes, option authorship and votes. Everything is keyed by playerId. */
export class BluffPrivate {
  scores: Record<string, number> = {};
  roster = new RosterLedger();
  usedPromptIds = new Set<string>();
  currentPromptId = "";
  fakes = new Map<string, Map<string, string>>();
  /** Option id -> author's playerId; empty string for the truth option. */
  optionAuthor = new Map<string, string>();
  truthOptionId = "";
  /** Voter's playerId -> chosen option id. */
  votes = new Map<string, string>();
  /** Options that are house decoys (authored by the prompt, shown as "House fake"). */
  decoyOptionIds = new Set<string>();
  /** Per-round awards accumulator, written by the reveal and read by the ceremony. */
  awardHistory: AwardHistoryEntry[] = [];
  /** The players tied at the top when a sudden-death round began (empty in every other round). */
  contenders = new Set<string>();

  constructor(readonly prompts: PromptRepository) {}

  clearRound(): void {
    this.currentPromptId = "";
    this.fakes.clear();
    this.optionAuthor.clear();
    this.truthOptionId = "";
    this.votes.clear();
    this.decoyOptionIds.clear();
    this.contenders.clear();
  }

  clearGame(): void {
    this.clearRound();
    this.scores = {};
    this.roster.clear();
    this.usedPromptIds.clear();
    this.awardHistory = [];
  }
}
