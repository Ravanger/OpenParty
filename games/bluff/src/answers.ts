/** The spoken forms of the numbers one to twenty, so a digit and its word fold together. */
const NUMBER_WORDS: Record<string, string> = {
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
  ten: "10",
  eleven: "11",
  twelve: "12",
  thirteen: "13",
  fourteen: "14",
  fifteen: "15",
  sixteen: "16",
  seventeen: "17",
  eighteen: "18",
  nineteen: "19",
  twenty: "20",
};

const ARTICLES = ["the ", "an ", "a "];

/**
 * The comparable form of a free-text answer: diacritics stripped, lowercased, punctuation and
 * repeated whitespace removed, one leading article dropped, and number words one to twenty
 * folded onto digits. Letters and digits of every script are kept; an answer with none (only
 * emoji or punctuation) is compared by its own text with whitespace collapsed. Pure; the rules
 * use it to tell a near-duplicate of the truth or of another fake apart from an honestly
 * different answer.
 */
export function normalizeAnswer(text: string): string {
  const decomposed = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const folded = decomposed
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  // With no letter or digit the fold leaves nothing, so every such answer would match every other.
  if (!/[\p{L}\p{N}]/u.test(folded)) return text.replace(/\s+/g, " ").trim();
  let stripped = folded;
  for (const article of ARTICLES) {
    if (stripped.startsWith(article)) {
      stripped = stripped.slice(article.length).trim();
      break;
    }
  }
  return stripped
    .split(" ")
    .map((word) => NUMBER_WORDS[word] ?? word)
    .join(" ");
}
