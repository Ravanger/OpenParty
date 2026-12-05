import { type SchemaType, schema, t } from "@colyseus/schema";
import { BaseGameState } from "@openparty/shared/schema";

export const BluffOption = schema(
  {
    id: t.string().default(""),
    text: t.string().default(""),
    votes: t.number().default(0),
    authorName: t.string().default(""),
  },
  "BluffOption",
);
export type BluffOption = SchemaType<typeof BluffOption>;

export const RevealEntry = schema(
  {
    playerId: t.string().default(""),
    name: t.string().default(""),
    roundPoints: t.number().default(0),
    fooledCount: t.number().default(0),
    guessedTruth: t.boolean().default(false),
    perfectBluff: t.boolean().default(false),
  },
  "RevealEntry",
);
export type RevealEntry = SchemaType<typeof RevealEntry>;

export const ScoreEntry = schema(
  {
    playerId: t.string().default(""),
    name: t.string().default(""),
    score: t.number().default(0),
    hasLeft: t.boolean().default(false),
  },
  "ScoreEntry",
);
export type ScoreEntry = SchemaType<typeof ScoreEntry>;

export const PlayerPrivate = schema(
  { myOptionId: t.string().default(""), myVote: t.string().default("") },
  "PlayerPrivate",
);
export type PlayerPrivate = SchemaType<typeof PlayerPrivate>;

/** One post-game ceremony row: an award, its winners (ties shared) and a detail line. */
export const Award = schema(
  {
    id: t.string().default(""),
    title: t.string().default(""),
    winnerNames: t.array("string"),
    detail: t.string().default(""),
  },
  "Award",
);
export type Award = SchemaType<typeof Award>;

/** The fake of the game: the fake that earned the most votes in a single round. */
export const BestFake = schema(
  {
    text: t.string().default(""),
    authorId: t.string().default(""),
    authorName: t.string().default(""),
    promptText: t.string().default(""),
    votes: t.number().default(0),
  },
  "BestFake",
);
export type BestFake = SchemaType<typeof BestFake>;

export const BluffState = BaseGameState.extend(
  {
    promptText: t.string().default(""),
    roundNumber: t.number().default(0),
    totalRounds: t.number().default(0),
    choices: t.array(BluffOption),
    truthRevealedId: t.string().default(""),
    votesCast: t.number().default(0),
    votesExpected: t.number().default(0),
    progress: t.map("boolean"),
    results: t.array(RevealEntry),
    scoreboard: t.array(ScoreEntry),
    awards: t.array(Award),
    /** The Fake of the game: zero or one record (only one can be written per game). */
    bestFake: t.array(BestFake),
    rejectedTexts: t.number().default(0),
    /** True when the round in progress is the sudden-death round (one past totalRounds). */
    suddenDeath: t.boolean().default(false),
    mine: t.map(PlayerPrivate).view(),
  },
  "BluffState",
);
export type BluffState = SchemaType<typeof BluffState>;

/** The BluffState fields every client may see; `mine` is `.view()`-only. */
export const BLUFF_PUBLIC_FIELDS = [
  "promptText",
  "roundNumber",
  "totalRounds",
  "choices",
  "truthRevealedId",
  "votesCast",
  "votesExpected",
  "progress",
  "results",
  "scoreboard",
  "awards",
  "bestFake",
  "rejectedTexts",
  "suddenDeath",
] as const;
