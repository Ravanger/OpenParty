# Bluff prompts

One `.jsonc` file per pack, loaded in name order. Each pack is shaped:

```jsonc
{
  "id": "<kebab-case>",
  "prompts": [
    {
      "id": "<kebab-case>",
      "question": "…",
      "truth": "…",
      "rating": "family",            // optional, default "family"; or "mature"
      "aliases": ["12"],             // optional, accepted spellings of the truth
      "decoys": ["thirteen", "eleven"], // optional, up to 6 house fakes
      "source": "a book, a museum page, a standard" // optional, where the fact came from
    }
  ]
}
```

- Pack ids and prompt ids must be unique across every file (a duplicate refuses to start).
- Prompt id format: lowercase kebab-case.
- Comments are allowed (JSONC) and ignored.
- `aliases` and `decoys` must be non-empty strings once trimmed; a prompt may carry at most 6 decoys.
- A decoy must not equal the truth or any alias (compared case-insensitively after trimming) — the truth is already what every player knows.

**Family vs mature:** *family* prompts are safe for any audience. *Mature* prompts may cover adult themes (crime, sex, drugs, swearing) — still never hate or real private people. The `contentRating` option (`"any"` by default) decides what a game may offer; a `"family"`-rated room never draws a mature prompt. `loadContent` refuses to start with fewer than 6 family-rated prompts.

**Source:** `source` is optional free text naming where the fact came from (a book, a museum page, a standard) so a disputed truth can be checked. Prompts added by #423/#424 must carry it.

**Quality bar:** the truth must be surprising enough to sound fake. If most players already know the answer, there is nothing left to bluff — replace it.
