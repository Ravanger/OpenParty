import { loadJsoncDirWithFiles } from "@openparty/content";
import { z } from "zod";
import { normalizeAnswer } from "../answers.js";

/** The most decoys a single prompt may carry. */
export const MAX_DECOYS = 6;

const PromptSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/, "id must be lowercase kebab-case"),
  question: z.string().min(1).max(200),
  truth: z.string().min(1).max(80),
  /** "mature" prompts are only offered when the room's content rating allows them. */
  rating: z.enum(["family", "mature"]).default("family"),
  /** Accepted spellings of the truth; empty entries are refused by loadPrompts. */
  aliases: z.array(z.string()).default([]),
  /** House fakes the prompt offers beyond its own lies; empty and truth/alias-equal entries are refused by loadPrompts. */
  decoys: z.array(z.string()).default([]),
  /** Optional free text naming where the fact came from. */
  source: z.string().optional(),
});

/** The prompts a game draws from; ids are unique across all files. The input type: `rating`,
 * `aliases` and `decoys` may be omitted, as in the pack files (the schema supplies the defaults). */
export type Prompt = z.input<typeof PromptSchema>;

/** What the schema holds after applying its defaults; the loader and internal checks use this. */
type LoadedPrompt = z.output<typeof PromptSchema>;

const PromptPackSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/, "id must be lowercase kebab-case"),
  prompts: z.array(PromptSchema).min(1, "prompts must not be empty"),
});

export class PromptRepository {
  constructor(private readonly prompts: Prompt[]) {}

  all(): Prompt[] {
    return [...this.prompts];
  }

  byId(id: string): Prompt | undefined {
    return this.prompts.find((p) => p.id === id);
  }

  /** The prompts a game may draw from; "family" excludes mature ones (an unrated prompt is family). */
  pool(rating: "any" | "family"): Prompt[] {
    return this.prompts.filter((p) => rating === "any" || p.rating !== "mature");
  }
}

export function promptsFromArray(prompts: Prompt[]): PromptRepository {
  return new PromptRepository(prompts);
}

/** Throws naming the file and prompt id when a prompt's aliases or decoys are unusable. */
function checkPrompt(file: string, prompt: LoadedPrompt): void {
  const aliases = prompt.aliases;
  const decoys = prompt.decoys;
  const emptyAlias = aliases.some((alias) => alias.trim().length === 0);
  if (emptyAlias) {
    throw new Error(`[Pack] ${file}: prompt "${prompt.id}" has an empty alias`);
  }
  if (decoys.length > MAX_DECOYS) {
    throw new Error(
      `[Pack] ${file}: prompt "${prompt.id}" has ${decoys.length} decoys; the maximum is ${MAX_DECOYS}`,
    );
  }
  const emptyDecoy = decoys.some((decoy) => decoy.trim().length === 0);
  if (emptyDecoy) {
    throw new Error(`[Pack] ${file}: prompt "${prompt.id}" has an empty decoy`);
  }
  const normalizedDecoys = decoys.map(normalizeAnswer);
  if (normalizedDecoys.includes(normalizeAnswer(prompt.truth))) {
    throw new Error(`[Pack] ${file}: prompt "${prompt.id}" has a decoy equal to the truth`);
  }
  const normalizedAliases = new Set(aliases.map(normalizeAnswer));
  if (normalizedDecoys.some((decoy) => normalizedAliases.has(decoy))) {
    throw new Error(`[Pack] ${file}: prompt "${prompt.id}" has a decoy equal to an alias`);
  }
}

/**
 * Server-side only: touches node:fs. Clients receive the prompt through synced room state.
 * Reads the directory's `.jsonc` pack files, each shaped `{ "id", "prompts": [...] }`; a missing
 * directory, invalid JSON, a schema failure, a bad alias/decoy, a duplicate pack id or a duplicate
 * prompt id throws.
 */
export async function loadPrompts(dir: string): Promise<PromptRepository> {
  const packs = await loadJsoncDirWithFiles(dir, PromptPackSchema, {
    idOf: (pack) => pack.id,
    label: "Pack",
  });
  const seenIn = new Map<string, string>();
  for (const pack of packs) {
    for (const prompt of pack.value.prompts) {
      checkPrompt(pack.file, prompt);
      const earlier = seenIn.get(prompt.id);
      if (earlier !== undefined) {
        throw new Error(
          `Duplicate Prompt id "${prompt.id}" in ${pack.file}; already used in ${earlier}`,
        );
      }
      seenIn.set(prompt.id, pack.file);
    }
  }
  return new PromptRepository(packs.flatMap((pack) => pack.value.prompts));
}
