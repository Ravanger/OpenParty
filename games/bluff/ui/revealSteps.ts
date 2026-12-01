/** The minimum per-step length of a fitted reveal sequence: 1.2 s per option. */
const MIN_STEP_MS = 1200;

/** One staged step of a Reveal phase: the ms offset at which it starts and how long it runs. */
export interface RevealStep {
  /** The zero-based step index, aligned with the display order (fakes first, truth last). */
  index: number;
  /** Milliseconds since the phase started at which this step begins. */
  startMs: number;
  /** How long this step runs, in ms. */
  durationMs: number;
}

/**
 * The staging schedule for a Reveal phase: one step per option, in the display order
 * (fakes first in ascending vote order, the truth last). Each step is 1.2 s when the whole
 * sequence fits `totalMs`; otherwise the steps share the time evenly — proportional compression
 * wins over the 1.2 s minimum, because `totalMs` can be as low as 1 s. The last step ends
 * exactly at `totalMs`, so it is never cut off. Empty when there is nothing to stage or no clock.
 */
export function revealSteps(optionCount: number, totalMs: number): RevealStep[] {
  if (optionCount <= 0 || totalMs <= 0) return [];
  const natural = optionCount * MIN_STEP_MS;
  const durationMs = natural <= totalMs ? MIN_STEP_MS : totalMs / optionCount;
  return Array.from({ length: optionCount }, (_, index) => ({
    index,
    startMs: index * durationMs,
    durationMs,
  }));
}
