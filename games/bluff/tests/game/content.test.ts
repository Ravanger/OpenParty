import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { stripJsonComments } from "@openparty/content";
import { mulberry32, required } from "@openparty/core";
import { drawPool } from "@openparty/core/kits";
import { beforeEach, describe, expect, it } from "vitest";
import { normalizeAnswer } from "../../src/answers.js";
import {
  loadPrompts,
  MAX_DECOYS,
  type Prompt,
  promptsFromArray,
} from "../../src/content/PromptRepository.js";
import { contentDir, loadContent, MIN_PROMPTS } from "../../src/loadContent.js";
import { Table } from "./support.js";

const REPO_CONTENT = join(import.meta.dirname, "..", "..", "content", "prompts");

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "bluff-"));
});

const prompt = (id: string) => ({ id, question: `Question ${id}?`, truth: `Answer ${id}` });
const packText = (id: string, prompts: unknown[]) => JSON.stringify({ id, prompts });
const writePacks = (...files: [name: string, text: string][]) =>
  Promise.all(files.map(([name, text]) => writeFile(join(dir, name), text)));

describe("contentDir", () => {
  it("defaults to content/prompts next to the entry file", () => {
    const entry = pathToFileURL(join(dir, "server.ts")).href;
    expect(contentDir({}, entry)).toBe(join(dir, "content", "prompts"));
  });
});

describe("PromptRepository", () => {
  it("returns a copy of the prompts and looks them up by id", () => {
    const prompts = promptsFromArray([
      { id: "a", question: "Q?", truth: "A" },
      { id: "b", question: "R?", truth: "B" },
    ]);
    prompts.all().push({ id: "c", question: "S?", truth: "C" });
    expect(prompts.all().map((p) => p.id)).toEqual(["a", "b"]);
    expect(prompts.byId("b")?.truth).toBe("B");
    expect(prompts.byId("nope")).toBeUndefined();
  });
});

describe("loadPrompts", () => {
  it("loads every prompt of the pack files in name order, ignoring comments", async () => {
    await writePacks(
      [
        "a.jsonc",
        `// a pack\n{\n  /* the list */\n  "id": "alpha",\n  "prompts": [${JSON.stringify(
          prompt("a1"),
        )}]\n}`,
      ],
      ["b.jsonc", packText("beta", [prompt("b1"), prompt("b2")])],
    );
    const repo = await loadPrompts(dir);
    expect(repo.all().map((p) => p.id)).toEqual(["a1", "b1", "b2"]);
  });

  it("rejects a prompt with an invalid id", async () => {
    await writePacks([
      "a.jsonc",
      packText("alpha", [{ id: "Bad Id", question: "Q?", truth: "A" }]),
    ]);
    await expect(loadPrompts(dir)).rejects.toThrow("failed validation");
  });

  it("rejects a duplicate prompt id across files and names both files", async () => {
    await writePacks(
      ["a.jsonc", packText("alpha", [prompt("x")])],
      ["b.jsonc", packText("beta", [prompt("x")])],
    );
    await expect(loadPrompts(dir)).rejects.toThrow(
      'Duplicate Prompt id "x" in b.jsonc; already used in a.jsonc',
    );
  });

  it("rejects a duplicate pack id", async () => {
    await writePacks(
      ["a.jsonc", packText("same", [prompt("a1")])],
      ["b.jsonc", packText("same", [prompt("b1")])],
    );
    await expect(loadPrompts(dir)).rejects.toThrow('Duplicate Pack id "same" in b.jsonc');
  });

  it("rejects an empty prompt list", async () => {
    await writePacks(["a.jsonc", packText("alpha", [])]);
    await expect(loadPrompts(dir)).rejects.toThrow("failed validation");
  });

  it("rejects invalid JSON", async () => {
    await writePacks(["a.jsonc", "{ not json"]);
    await expect(loadPrompts(dir)).rejects.toThrow("Invalid JSON");
  });

  it("rejects a missing directory", async () => {
    await expect(loadPrompts(join(dir, "nope"))).rejects.toThrow("Pack directory not found");
  });
});

describe("loadContent", () => {
  it("refuses to start with fewer than the minimum prompts", async () => {
    const ids = Array.from({ length: MIN_PROMPTS - 1 }, (_, i) => `p${i}`);
    await writePacks(["a.jsonc", packText("alpha", ids.map(prompt))]);
    await expect(loadContent(dir)).rejects.toThrow(
      `Need at least ${MIN_PROMPTS} prompts in ${dir}, found ${MIN_PROMPTS - 1}`,
    );
  });

  it("loads the repo-shipped prompts", async () => {
    const prompts = await loadContent(REPO_CONTENT);
    expect(prompts.all().length).toBe(141);
    expect(prompts.byId("most-time-zones")?.truth).toBe("France");
  });
});

const family = (id: string, overrides: Partial<Prompt> = {}): Prompt => ({
  id,
  question: `Question ${id}?`,
  truth: `Answer ${id}`,
  ...overrides,
});

describe("prompt schema extras", () => {
  it("loads a prompt with rating, aliases, decoys and source", async () => {
    await writePacks([
      "a.jsonc",
      packText("alpha", [
        family("a1", {
          rating: "mature",
          aliases: ["12"],
          decoys: ["thirteen", "eleven"],
          source: "A museum page",
        }),
      ]),
    ]);
    const repo = await loadPrompts(dir);
    const prompt = repo.byId("a1");
    expect(prompt?.rating).toBe("mature");
    expect(prompt?.aliases).toEqual(["12"]);
    expect(prompt?.decoys).toEqual(["thirteen", "eleven"]);
    expect(prompt?.source).toBe("A museum page");
  });

  it("defaults rating to family and aliases/decoys to empty when absent", async () => {
    await writePacks(["a.jsonc", packText("alpha", [prompt("a1")])]);
    const repo = await loadPrompts(dir);
    expect(repo.byId("a1")).toMatchObject({ rating: "family", aliases: [], decoys: [] });
    expect(repo.byId("a1")?.source).toBeUndefined();
  });

  it("still loads a prompt without source", async () => {
    await writePacks(["a.jsonc", packText("alpha", [family("a1", { rating: "family" })])]);
    await expect(loadPrompts(dir)).resolves.toBeDefined();
  });

  it("refuses an empty alias naming the file and prompt id", async () => {
    await writePacks(["a.jsonc", packText("alpha", [family("a1", { aliases: [""] })])]);
    await expect(loadPrompts(dir)).rejects.toThrow('a.jsonc: prompt "a1" has an empty alias');
  });

  it("refuses an empty decoy naming the file and prompt id", async () => {
    await writePacks(["a.jsonc", packText("alpha", [family("a1", { decoys: [" "] })])]);
    await expect(loadPrompts(dir)).rejects.toThrow('a.jsonc: prompt "a1" has an empty decoy');
  });

  it("refuses more than the maximum decoys naming the file and prompt id", async () => {
    const decoys = Array.from({ length: MAX_DECOYS + 1 }, (_, i) => `d${i + 1}`);
    await writePacks(["a.jsonc", packText("alpha", [family("a1", { decoys })])]);
    await expect(loadPrompts(dir)).rejects.toThrow(
      `a.jsonc: prompt "a1" has ${MAX_DECOYS + 1} decoys; the maximum is ${MAX_DECOYS}`,
    );
  });

  it.each([
    ["France", "france"],
    ["ten", "10"],
  ])("refuses a decoy matching the normalized truth %s", async (truth, decoy) => {
    await writePacks(["a.jsonc", packText("alpha", [family("a1", { truth, decoys: [decoy] })])]);
    await expect(loadPrompts(dir)).rejects.toThrow(
      'a.jsonc: prompt "a1" has a decoy equal to the truth',
    );
  });

  it.each([
    ["a dozen", "12", "12"],
    ["Munich", "München", "Munchen!"],
  ])("refuses a decoy matching a normalized alias of %s", async (truth, alias, decoy) => {
    await writePacks([
      "a.jsonc",
      packText("alpha", [family("a1", { truth, aliases: [alias], decoys: [decoy] })]),
    ]);
    await expect(loadPrompts(dir)).rejects.toThrow(
      'a.jsonc: prompt "a1" has a decoy equal to an alias',
    );
  });

  it("refuses a bad rating value", async () => {
    await writePacks([
      "a.jsonc",
      packText("alpha", [{ id: "a1", question: "Q?", truth: "A", rating: "extreme" }]),
    ]);
    await expect(loadPrompts(dir)).rejects.toThrow("failed validation");
  });
});

describe("PromptRepository pool", () => {
  it("returns only family-rated prompts for family, everything for any", async () => {
    const repo = promptsFromArray([
      { id: "f1", question: "Q?", truth: "A", rating: "family" },
      { id: "m1", question: "Q?", truth: "A", rating: "mature" },
      { id: "f2", question: "Q?", truth: "A", rating: "family" },
    ]);
    expect(repo.pool("family").map((p) => p.id)).toEqual(["f1", "f2"]);
    expect(repo.pool("any").map((p) => p.id)).toEqual(["f1", "m1", "f2"]);
  });
});

describe("loadContent family floor", () => {
  it("refuses fewer than MIN_PROMPTS family-rated prompts, naming the dir", async () => {
    const prompts = Array.from({ length: MIN_PROMPTS }, (_, i) => family(`p${i}`));
    prompts[0] = family("p0", { rating: "mature" });
    await writePacks(["a.jsonc", packText("alpha", prompts)]);
    await expect(loadContent(dir)).rejects.toThrow(
      `Need at least ${MIN_PROMPTS} family-rated prompts in ${dir}, found ${MIN_PROMPTS - 1}`,
    );
  });
});

describe("shipped prompt library", () => {
  it("ships at least 100 family prompts in at least 8 packs", async () => {
    const files = (await readdir(REPO_CONTENT)).filter((f) => f.endsWith(".jsonc"));
    const repo = await loadContent(REPO_CONTENT);
    expect(files.length).toBeGreaterThanOrEqual(8);
    expect(repo.pool("family").length).toBeGreaterThanOrEqual(100);
  });

  it("keeps ids unique, and gives every prompt a source and at least two decoys", async () => {
    const repo = await loadContent(REPO_CONTENT);
    const all = repo.all();
    expect(new Set(all.map((p) => p.id)).size).toBe(all.length);
    for (const p of all) {
      expect(p.source?.trim().length ?? 0, `${p.id} source`).toBeGreaterThan(0);
      expect((p.decoys ?? []).length, `${p.id} decoys`).toBeGreaterThanOrEqual(2);
    }
  });

  it("keeps question and truth within the schema limits and out of the question, and decoys distinct from the truth and aliases", async () => {
    const repo = await loadContent(REPO_CONTENT);
    for (const p of repo.all()) {
      expect(p.question.length, `${p.id} question`).toBeLessThanOrEqual(200);
      expect(p.truth.length, `${p.id} truth`).toBeLessThanOrEqual(80);
      const truth = normalizeAnswer(p.truth);
      const question = normalizeAnswer(p.question);
      expect(truth.length, `${p.id} truth`).toBeGreaterThan(0);
      expect(question.includes(truth), `${p.id} truth inside its own question`).toBe(false);
      const aliases = (p.aliases ?? []).map(normalizeAnswer);
      for (const decoy of p.decoys ?? []) {
        const d = normalizeAnswer(decoy);
        expect(d, `${p.id} empty decoy`).not.toBe("");
        expect(d === truth, `${p.id} decoy equals the truth`).toBe(false);
        expect(aliases.includes(d), `${p.id} decoy equals an alias`).toBe(false);
      }
    }
  });
});

describe("mature prompt library", () => {
  it("ships at least 30 mature prompts in at least 3 packs, each pack all mature or all family", async () => {
    const files = (await readdir(REPO_CONTENT)).filter((f) => f.endsWith(".jsonc")).sort();
    let mature = 0;
    const maturePacks: string[] = [];
    const mixed: string[] = [];
    for (const file of files) {
      const raw = await readFile(join(REPO_CONTENT, file), "utf8");
      const pack = JSON.parse(stripJsonComments(raw)) as {
        id: string;
        prompts: Array<{ id: string; rating?: string }>;
      };
      const m = pack.prompts.filter((p) => p.rating === "mature").length;
      const f = pack.prompts.length - m;
      if (m > 0 && f > 0) mixed.push(file);
      if (m > 0) maturePacks.push(file);
      mature += m;
    }
    expect(mature).toBeGreaterThanOrEqual(30);
    expect(maturePacks.length).toBeGreaterThanOrEqual(3);
    expect(mixed).toEqual([]);
  });

  it("never draws a mature prompt in 200 seeded draws", async () => {
    const repo = await loadContent(REPO_CONTENT);
    const pool = repo.pool("family");
    const rng = mulberry32(2026);
    const usedIds = new Set<string>();
    for (let i = 0; i < 200; ++i) {
      const { items } = drawPool(pool, usedIds, 1);
      const prompt = required(items[Math.floor(rng() * items.length)], "drawn prompt");
      usedIds.add(prompt.id);
      expect(prompt.rating ?? "family").not.toBe("mature");
    }
  });
});

describe("contentRating draw", () => {
  const MIXED_PROMPTS = [
    { id: "f1", question: "Family one?", truth: "one", rating: "family" as const },
    { id: "f2", question: "Family two?", truth: "two", rating: "family" as const },
    { id: "f3", question: "Family three?", truth: "three", rating: "family" as const },
    { id: "f4", question: "Family four?", truth: "four", rating: "family" as const },
    { id: "m1", question: "Mature one?", truth: "five", rating: "mature" as const },
  ];

  const playRound = (t: Table): void => {
    t.submitFake("p1", "fake one");
    t.submitFake("p2", "fake two");
    t.submitFake("p3", "fake three");
    t.submitFake("p4", "fake four");
    for (const voter of ["p1", "p2", "p3", "p4"]) {
      const index = t.state.choices.findIndex((o) => t.priv.optionAuthor.get(o.id) !== voter);
      t.act(voter, "CAST_VOTE", { optionId: t.state.choices[index]?.id ?? "" });
    }
    t.tick(20_000);
  };

  it("never draws a mature prompt when contentRating is family", () => {
    const t = Table.started({
      prompts: MIXED_PROMPTS,
      options: { contentRating: "family", rounds: 6 },
    });
    for (let round = 0; round < 6; ++round) {
      expect(t.phase).toBe("Writing");
      expect(t.state.promptText).not.toBe("Mature one?");
      playRound(t);
    }
  });

  it("draws mature prompts when contentRating is any", () => {
    const t = Table.started({
      prompts: MIXED_PROMPTS,
      options: { contentRating: "any", rounds: 5 },
    });
    const drawn = new Set<string>();
    for (let round = 0; round < 5; ++round) {
      drawn.add(t.state.promptText);
      if (round < 4) playRound(t);
    }
    expect(drawn.has("Mature one?")).toBe(true);
  });
});
