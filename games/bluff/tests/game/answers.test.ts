import { describe, expect, it } from "vitest";
import { normalizeAnswer } from "../../src/answers.js";

describe("normalizeAnswer", () => {
  it("folds case and surrounding whitespace", () => {
    expect(normalizeAnswer("  Sydney  ")).toBe("sydney");
    expect(normalizeAnswer("CANBERRA")).toBe("canberra");
  });

  it("collapses repeated whitespace", () => {
    expect(normalizeAnswer("the   big\n\tcity")).toBe("big city");
  });

  it("strips surrounding punctuation and stray characters", () => {
    expect(normalizeAnswer("elephant!")).toBe("elephant");
    expect(normalizeAnswer("(canberra).")).toBe("canberra");
  });

  it("strips a leading article", () => {
    expect(normalizeAnswer("the elephant")).toBe("elephant");
    expect(normalizeAnswer("an apple")).toBe("apple");
    expect(normalizeAnswer("a cat")).toBe("cat");
  });

  it("does not strip letters that merely start with an article", () => {
    expect(normalizeAnswer("australia")).toBe("australia");
    expect(normalizeAnswer("atlantic")).toBe("atlantic");
  });

  it("strips diacritics", () => {
    expect(normalizeAnswer("Café")).toBe("cafe");
    expect(normalizeAnswer("naïve")).toBe("naive");
    expect(normalizeAnswer("São Paulo")).toBe("sao paulo");
  });

  it("maps number words one to twenty onto digits", () => {
    expect(normalizeAnswer("twelve")).toBe("12");
    expect(normalizeAnswer("Twelve")).toBe("12");
    expect(normalizeAnswer("twenty")).toBe("20");
    expect(normalizeAnswer("one")).toBe("1");
    expect(normalizeAnswer("nineteen")).toBe("19");
  });

  it("treats digits and number words alike", () => {
    expect(normalizeAnswer("12")).toBe(normalizeAnswer("twelve"));
    expect(normalizeAnswer("twenty")).toBe(normalizeAnswer("20"));
  });

  it("leaves hyphenated number words past twenty alone", () => {
    expect(normalizeAnswer("twenty-one")).toBe("twenty-one");
  });

  it("normalizes truth and a matching alias to the same form", () => {
    expect(normalizeAnswer("The Capital City Of Australia")).toBe(
      normalizeAnswer("capital city of australia"),
    );
  });
});
