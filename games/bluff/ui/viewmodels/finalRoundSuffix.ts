import { BluffOptionsSchema, DEFAULT_OPTIONS } from "../../src/options.js";
import type { BluffState } from "../../src/state.js";

/**
 * The " x2" suffix for the final round's label (the last regular round only — the
 * sudden-death round is never suffixed), empty in every other case. Reads the room's
 * options from `state.options`; falls back to the defaults when the JSON is absent or bad.
 */
export function finalRoundSuffix(state: BluffState | undefined): string {
  if (state === undefined) return "";
  let raw: unknown = {};
  try {
    raw = JSON.parse(state.options);
  } catch {
    raw = {};
  }
  const parsed = BluffOptionsSchema.safeParse(raw);
  const multiplier = parsed.success
    ? parsed.data.finalRoundMultiplier
    : DEFAULT_OPTIONS.finalRoundMultiplier;
  if (multiplier <= 1) return "";
  if (state.roundNumber <= 0 || state.roundNumber !== state.totalRounds) return "";
  return ` x${multiplier}`;
}
