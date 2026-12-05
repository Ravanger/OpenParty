/**
 * The fakes the Bluff bot writes for a prompt, and the heuristics it votes with.
 *
 * The pools live in this file — `PLACE_POOL`, `PERSON_POOL`, `THING_POOL` and `DURATION_POOL` —
 * so content authors can extend them in place without touching the bot. Everything here is pure
 * and deterministic for a seeded `rng`: callers pass the bot's own random source and get the
 * same answer on every replay.
 */

/** The shape a question asks for, used to pick a plausible fake and to score options on the board. */
export type FakeKind = "count" | "year" | "duration" | "place" | "person" | "thing";

/** Places a fake answer can be: content authors may extend this list in place. */
export const PLACE_POOL: readonly string[] = [
  "Canberra",
  "Oslo",
  "Lisbon",
  "Nairobi",
  "Reykjavik",
  "Adelaide",
  "Copenhagen",
  "Santiago",
  "Tbilisi",
  "Wellington",
];

/** People a fake answer can be: content authors may extend this list in place. */
export const PERSON_POOL: readonly string[] = [
  "Ada Meijer",
  "Bram Okafor",
  "Clara Lindqvist",
  "Dario Fernandez",
  "Elena Petrova",
  "Farid Haddad",
  "Greta Kowalski",
  "Hassan Ali",
  "Ines Moreau",
  "Jonas Weber",
];

/** Noun phrases a fake answer can be: content authors may extend this list in place. */
export const THING_POOL: readonly string[] = [
  "a blue umbrella",
  "a train ticket",
  "the morning fog",
  "a brass compass",
  "a worn-out metronome",
  "a pocket knife",
  "the last page of a book",
  "a candle stub",
  "a small paper plane",
  "a rusty bicycle",
];

/** Durations a fake answer can be — all carry a number and a unit: content authors may extend this list in place. */
export const DURATION_POOL: readonly string[] = [
  "a few seconds",
  "a few minutes",
  "an hour or two",
  "a couple of hours",
  "a few days",
  "a week or two",
  "a month",
  "a couple of weeks",
  "a few months",
  "a year or two",
];

/** Silly phrases a bot never picks as a vote — the old fakes read like bad jokes next to a real answer. */
export const SILLY_WORDS: readonly string[] = [
  "the moon",
  "a sandwich",
  "tuesday",
  "absolutely not",
  "a purple ladder",
  "the sound of rain",
  "my neighbour's cat",
];

/** Magnitude used for a count fake when the question names none. */
const FALLBACK_MAGNITUDE = 10;

/** Reads what the question asks for: count, year, duration, place, person or thing (the default). */
export function classifyQuestion(text: string): FakeKind {
  const question = text.trim().toLowerCase();
  if (/\bhow many\b/.test(question) || /\bhow much\b/.test(question)) return "count";
  if (/\bwhat year\b/.test(question) || /\bwhich year\b/.test(question)) return "year";
  if (/\bhow long\b/.test(question)) return "duration";
  if (
    /\bwhich (country|city|capital|area|region|continent|island|sea|desert|river|mountain|forest|lake|bay|valley|ocean)\b/.test(
      question,
    )
  )
    return "place";
  if (/\bwho\b/.test(question)) return "person";
  return "thing";
}

/** The largest number the question mentions, or {@link FALLBACK_MAGNITUDE} when it mentions none. */
function magnitudeOf(question: string): number {
  const numbers = [...question.matchAll(/\d+/g)].map((match) => Number(match[0]));
  if (numbers.length === 0) return FALLBACK_MAGNITUDE;
  return Math.max(...numbers);
}

/** A finite `[0, 1)` draw from `rng`; malformed values fall back to 0 so the fake stays plausible. */
function clamped(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(0.999999, Math.max(0, value));
}

/** Draws one element from `pool`; `pool` is never empty by construction, so the result is never undefined. */
function pick<T>(pool: readonly T[], value: number): T {
  const index = Math.min(pool.length - 1, Math.max(0, Math.floor(value * pool.length)));
  return pool[index] as T;
}

/**
 * A plausible fake for `question`, shaped like the answer to its question kind: a number near a
 * magnitude for counts, a four-digit year, a unit-bearing duration, or one of the pools. The
 * bot never submits empty or over-long text. Deterministic for a seeded `rng`.
 */
export function fakeFor(kind: FakeKind, question: string, rng: () => number): string {
  switch (kind) {
    case "count": {
      const magnitude = magnitudeOf(question);
      return String(Math.max(1, Math.round(magnitude * (0.5 + clamped(rng())))));
    }
    case "year":
      return String(1900 + Math.floor(clamped(rng()) * 130));
    case "duration":
      return pick(DURATION_POOL, clamped(rng()));
    case "place":
      return pick(PLACE_POOL, clamped(rng()));
    case "person":
      return pick(PERSON_POOL, clamped(rng()));
    case "thing":
      return pick(THING_POOL, clamped(rng()));
  }
}

/** Whether `text` has the shape the question asks for — the first factor in the vote score. */
function shapeMatches(kind: FakeKind, text: string): boolean {
  switch (kind) {
    case "count":
      return /\d/.test(text);
    case "year":
      return /\b(1[0-9]{3}|2[0-9]{3})\b/.test(text);
    case "duration":
      return /\b(second|minute|hour|day|week|month|year)s?\b/i.test(text);
    case "place":
    case "person":
      return /[a-z]/i.test(text);
    case "thing":
      return true;
  }
}

/** Whether `text` contains a silliness the bot should never pick (an old fake read, a cliché joke). */
export function isJoke(text: string): boolean {
  const lower = text.toLowerCase();
  return SILLY_WORDS.some((word) => lower.includes(word));
}

/**
 * How plausible `text` is on the board for a `kind` question: the shape match is worth 2 points,
 * length close to the median option length is worth up to 1, and not being an obvious joke is
 * worth 1.
 */
export function optionScore(kind: FakeKind, text: string, medianLength: number): number {
  const value = text.trim();
  if (value === "") return 0;
  let score = 0;
  if (shapeMatches(kind, value)) score += 2;
  if (medianLength > 0) {
    score += Math.max(0, 1 - Math.abs(value.length - medianLength) / medianLength);
  }
  if (!isJoke(value)) score += 1;
  return score;
}
