import { describe, expect, it } from "vitest";
import { BluffState } from "../../src/state.js";
import { finalRoundSuffix } from "../../ui/viewmodels/finalRoundSuffix.js";

const stateWith = (
  overrides: { roundNumber?: number; totalRounds?: number; optionsJson?: string } = {},
): BluffState => {
  const state = new BluffState();
  state.roundNumber = overrides.roundNumber ?? 1;
  state.totalRounds = overrides.totalRounds ?? 1;
  state.options = overrides.optionsJson ?? "{}";
  return state;
};

describe("finalRoundSuffix", () => {
  it("is empty before any state arrives", () => {
    expect(finalRoundSuffix(undefined)).toBe("");
  });

  it("suffixes the final round with the configured multiplier", () => {
    expect(finalRoundSuffix(stateWith())).toBe(" x2");
    expect(
      finalRoundSuffix(stateWith({ optionsJson: JSON.stringify({ finalRoundMultiplier: 3 }) })),
    ).toBe(" x3");
  });

  it("is empty in earlier rounds and in sudden death", () => {
    expect(finalRoundSuffix(stateWith({ roundNumber: 2, totalRounds: 3 }))).toBe("");
    expect(finalRoundSuffix(stateWith({ roundNumber: 4, totalRounds: 3 }))).toBe("");
  });

  it("is empty when the multiplier is 1", () => {
    expect(
      finalRoundSuffix(stateWith({ optionsJson: JSON.stringify({ finalRoundMultiplier: 1 }) })),
    ).toBe("");
  });

  it("falls back to the defaults for absent or bad options JSON", () => {
    expect(finalRoundSuffix(stateWith({ optionsJson: "not json" }))).toBe(" x2");
    expect(
      finalRoundSuffix(stateWith({ optionsJson: JSON.stringify({ finalRoundMultiplier: 99 }) })),
    ).toBe(" x2");
  });
});
