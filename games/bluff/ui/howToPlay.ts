import { type HowToPlayStep, HowToPlayViewModel } from "@openparty/game-ui";
import { createRawSnippet, type Snippet } from "svelte";
import {
  type BluffOptions,
  BluffOptionsSchema,
  DEFAULT_OPTIONS,
  FOOL_POINTS,
  GUESS_POINTS,
} from "../src/options.js";
import type { BluffState } from "../src/state.js";
import type { BluffManager } from "./manager.js";

/**
 * The fixed worked example: an original prompt (not from the content folder) with one truth
 * and two fakes. Static on purpose — the sheet stays a text mock, not an interactive tutorial.
 */
const EXAMPLE = {
  prompt: "What is the largest continent on Earth?",
  truth: "Asia",
  fakes: ["Africa", "Europe"],
} as const;

/** The three-card mock rendered inside the vote step; built once from the fixed constant. */
const exampleSnippet: Snippet = createRawSnippet(() => ({
  render: () => `
    <figure class="htp-example-mock" style="margin:0;padding:0.75rem;border-radius:8px;background:var(--white);border:2px dashed var(--ink-soft);">
      <figcaption style="margin:0 0 0.5rem;font-family:var(--font-display);color:var(--ink);">${EXAMPLE.prompt}</figcaption>
      <ol style="display:flex;gap:0.5rem;list-style:none;margin:0;padding:0;">
        <li style="flex:1;border:2px solid var(--danger);border-radius:8px;padding:0.4rem 0.35rem 0.5rem;text-align:center;background:var(--paper);font-weight:700;">
          <span style="display:block;font-size:0.7rem;text-transform:uppercase;letter-spacing:0.06em;color:var(--danger);">The truth</span>${EXAMPLE.truth}
        </li>
        ${EXAMPLE.fakes
          .map(
            (fake) => `
        <li style="flex:1;border:2px solid var(--ink-soft);border-radius:8px;padding:0.4rem 0.35rem 0.5rem;text-align:center;background:var(--white);">${fake}</li>`,
          )
          .join("")}
      </ol>
      <p style="margin:0.5rem 0 0;font-size:0.9rem;color:var(--ink-soft);">One truth, two fakes — vote for the real one.</p>
    </figure>`,
}));

/** The four steps the shared sheet renders for a Bluff game. */
const STEP_COUNT = 4;

/** The room's options, or the defaults when `state.options` is missing or invalid. */
function optionsFrom(state: BluffState | undefined): BluffOptions {
  if (state === undefined) return DEFAULT_OPTIONS;
  let raw: unknown;
  try {
    raw = JSON.parse(state.options);
  } catch {
    return DEFAULT_OPTIONS;
  }
  const parsed = BluffOptionsSchema.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_OPTIONS;
}

/**
 * The four Bluff steps, with the scoring numbers read from `options.ts` (the fixed points
 * constants live there and in the room's options — never hardcoded). Falls back to the
 * schema defaults when the state or the options are absent.
 */
export function howToPlaySteps(state: BluffState | undefined): HowToPlayStep[] {
  const { finalRoundMultiplier, perfectBluffBonus } = optionsFrom(state);
  return [
    {
      title: "Write a lie",
      body: "Everyone answers the same question. Write a fake answer that is neither the truth nor another player's fake.",
    },
    {
      title: "Vote on the truth",
      body: "Look at the board and pick the answer you think is real. You can't pick your own fake.",
      example: exampleSnippet,
    },
    {
      title: "The reveal",
      body: `The truth is revealed. Guessed it? You score +${GUESS_POINTS}. A fake's author scores +${FOOL_POINTS} per player fooled.`,
    },
    {
      title: "Scoring",
      body:
        finalRoundMultiplier > 1
          ? `The final round is worth x${finalRoundMultiplier}. A perfect bluff — every other player picks your fake (needs 4+ players) — adds +${perfectBluffBonus}.`
          : `A perfect bluff — every other player picks your fake (needs 4+ players) — adds +${perfectBluffBonus}.`,
    },
  ];
}

/**
 * The content-rating line shown in the lobby's extras, or an empty string when the field is
 * absent or the options are unparseable (an older or broken state never shows a guess).
 */
export function contentRatingLine(state: BluffState | undefined): string {
  if (state === undefined) return "";
  let raw: unknown;
  try {
    raw = JSON.parse(state.options);
  } catch {
    return "";
  }
  if (raw === null || typeof raw !== "object" || !("contentRating" in raw)) return "";
  const parsed = BluffOptionsSchema.safeParse(raw);
  if (!parsed.success) return "";
  return parsed.data.contentRating === "family" ? "Content rating: family" : "Content rating: any";
}

/**
 * The shared sheet's view model for this game: the seen flag persists under the game's
 * `storagePrefix` ("bluff"), the sheet runs as an auto-advancing carousel when the viewer has
 * no seat, and the carousel is the seatless lobby's rules strip.
 */
export function createHowToPlay(manager: BluffManager): HowToPlayViewModel {
  return new HowToPlayViewModel(
    manager,
    { storage: window.localStorage, storagePrefix: "bluff" },
    () => STEP_COUNT,
  );
}
