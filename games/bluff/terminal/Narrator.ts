import { LOBBY_PHASE } from "@openparty/shared";
import { BluffOptionsSchema, DEFAULT_OPTIONS } from "../src/options.js";
import { PHASE } from "../src/phaseNames.js";
import type { BluffState } from "../src/state.js";

/** The final-round multiplier from the room's declared options (default when missing or bad). */
function finalRoundMultiplier(state: BluffState): number {
  let raw: unknown = {};
  try {
    raw = JSON.parse(state.options);
  } catch {
    raw = {};
  }
  const parsed = BluffOptionsSchema.safeParse(raw);
  return parsed.success ? parsed.data.finalRoundMultiplier : DEFAULT_OPTIONS.finalRoundMultiplier;
}

/** The bluff demo's commentator: the round header, one line per phase, and a score cross-check. */
export class Narrator {
  private readonly told = new Set<string>();
  private readonly revealPoints = new Map<string, number>();
  private inLobby = false;

  /** New lines for this state; call it on every state change. */
  update(state: BluffState): string[] {
    if (state.phase === LOBBY_PHASE) {
      if (this.inLobby) return [];
      this.told.clear();
      this.revealPoints.clear();
      this.inLobby = true;
      return [];
    }
    this.inLobby = false;
    switch (state.phase) {
      case PHASE.Writing:
        return this.writing(state);
      case PHASE.Voting:
        return this.once(`voting:${state.roundNumber}`) ? ["Vote on the real answer"] : [];
      case PHASE.Reveal:
        return this.reveal(state);
      case PHASE.Results:
        return this.results(state);
      default:
        return [];
    }
  }

  /** Where the scoreboard disagrees with the points the reveals printed; empty when it adds up. */
  discrepancies(state: BluffState): string[] {
    if (state.scoreboard.length === 0) return ["The scoreboard is empty"];
    return [...state.scoreboard].flatMap((row) => {
      const shown = this.revealPoints.get(row.playerId) ?? 0;
      return row.score === shown
        ? []
        : [`${row.name}: scoreboard says ${row.score}, the reveals add up to ${shown}`];
    });
  }

  private once(key: string): boolean {
    if (this.told.has(key)) return false;
    this.told.add(key);
    return true;
  }

  private header(state: BluffState): string {
    const suffix = state.roundNumber === state.totalRounds ? this.finalRoundSuffix(state) : "";
    return `=== Round ${state.roundNumber} of ${state.totalRounds}${suffix} ===`;
  }

  private finalRoundSuffix(state: BluffState): string {
    const multiplier = finalRoundMultiplier(state);
    return multiplier > 1 ? ` x${multiplier}` : "";
  }

  private writing(state: BluffState): string[] {
    if (!this.once(`writing:${state.roundNumber}`)) return [];
    const lines: string[] = [];
    if (state.roundNumber > 0) lines.push(this.header(state));
    if (state.suddenDeath) lines.push("=== SUDDEN DEATH ===");
    lines.push(`Writing — ${state.promptText}`);
    return lines;
  }

  private reveal(state: BluffState): string[] {
    if (!this.once(`reveal:${state.roundNumber}:${state.truthRevealedId}`)) return [];
    const lines: string[] = [];
    const truth = state.choices.find((choice) => choice.id === state.truthRevealedId);
    lines.push(`The truth was: ${truth?.text ?? "?"}`);
    for (const entry of [...state.results]) {
      this.revealPoints.set(
        entry.playerId,
        (this.revealPoints.get(entry.playerId) ?? 0) + entry.roundPoints,
      );
      const tag = entry.perfectBluff ? " — perfect bluff" : "";
      lines.push(
        `  ${entry.name}: ${entry.roundPoints} point${entry.roundPoints === 1 ? "" : "s"}${tag}`,
      );
    }
    return lines;
  }

  private results(state: BluffState): string[] {
    if (!this.once(`results:${state.roundNumber}`)) return [];
    const leader = [...state.scoreboard][0];
    const lines = [
      leader !== undefined ? `Final — ${leader.name} leads with ${leader.score}` : "Final",
      ...[...state.awards].map(
        (award) => `  ${award.title}: ${award.winnerNames.join(" & ")} (${award.detail})`,
      ),
    ];
    const best = state.bestFake[0];
    if (best !== undefined) {
      lines.push(
        `  Fake of the game: "${best.text}" by ${best.authorName} for "${best.promptText}" (${best.votes} vote${best.votes === 1 ? "" : "s"})`,
      );
    }
    return lines;
  }
}

/** The bluff demo's commentator: one line per phase, plus the discrepancy cross-check. */
export const bluffCommentator = () => {
  const narrator = new Narrator();
  return {
    narrate: (state: BluffState): readonly string[] => narrator.update(state),
    problems: (state: BluffState): readonly string[] => narrator.discrepancies(state),
  };
};
