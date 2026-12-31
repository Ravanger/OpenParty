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
- The loader rejects a decoy that matches the truth or any alias after `normalizeAnswer`. For example, `10` and `ten` count as the same answer.
- `question` is at most 200 characters; `truth` is at most 80 characters.
- `source` is required on shipped prompts and must name where the fact came from (a book, a museum page, a standard).
- The truth must not be contained in its own question (checked after `normalizeAnswer`).
- Questions mix shapes (counts, years, names, "what is X called", "what was originally…") so the bot's shape classifier (#422) and players see more than one kind.

**Family vs mature:** *family* prompts are safe for any audience. *Mature* prompts may cover adult themes — crime, drugs, sex-ed trivia, disasters and the adult-adjacent science of the body — but still never hate or harassment, and never claims about real private people. The `contentRating` option (`"any"` by default) decides what a game may offer; a `"family"`-rated room never draws a mature prompt. `loadContent` refuses to start with fewer than 6 family-rated prompts. Mature packs set `"rating": "mature"` explicitly and stay their own packs: a shipped pack is either all mature or all family (a mixed pack stays legal in the schema, but the shipped convention is not to mix).

**Source:** `source` is optional free text naming where the fact came from (a book, a museum page, a standard) so a disputed truth can be checked. Prompts added by #423/#424 must carry it.

**Quality bar:** the truth must be surprising enough to sound fake. If most players already know the answer, there is nothing left to bluff — replace it. No disputed claims; every truth is checkable in a reliable source. The same applies to mature truths: the fact must be solid and the source checkable, never a disputed or exaggerated claim.

## Shipped packs

| Pack | Prompts |
|---|---|
| `animals` | tree-climber, bee-eyes, shark-bones, blue-blood, space-survivor, crab-legs, octopus-hearts, crocodile-heart, only-flying-mammal, largest-land-animal, pit-viper-infrared, praying-mantis-legs |
| `geography` | most-time-zones, un-languages, most-lakes, one-syllable-state, deepest-lake, largest-island, most-people, smallest-continent, sahara-desert, everest-country, mariana-trench, smallest-country, most-countries |
| `history` | shortest-war, paper-money, first-best-picture, moon-walkers, first-circumnavigation, berlin-wall-fall-1989, longest-us-president, wheel-invented, first-women-vote, wwii-end, abolish-slavery, earhart-first-solo-crossing |
| `plants` | banana-plant, largest-flower, tallest-tree, largest-seed, corpse-flower, resurrection-plant, oldest-living-tree, nightshade-potato |
| `surprises` | baby-bones, fastest-checkmate, coffee-champion, alphabetical-word, driest-place, fastest-animal, chameleon-tongue, simplest-shape-name |
| `human-body` | adult-bones, largest-organ, adult-teeth, smallest-bone, blood-volume, longest-bone, insulin-organ, skull-bones, largest-muscle, muscle-count, largest-blood-vessel |
| `history-oddities` | jericho, eniac, leningrad-siege, mongol-empire, berlin-wall-built, eiffel-tower-opened, bicycle-german |
| `food-and-drink` | most-consumed-drink, most-eaten-fruit, most-expensive-spice, tea-biggest-country, rice-biggest-country, cocoa-biggest-country, coffee-biggest-country |
| `science-and-space` | largest-planet, smallest-planet, largest-moon, brightest-planet, mars-moons, closest-star |
| `words-and-names` | alphabet-letters, alphabet-consonants, alphabet-vowels, french-alphabet-letters |
| `sports-and-games` | soccer-players, basketball-players, volleyball-players, hockey-players, rugby-players |
| `inventions` | telephone-when, telephone-who, light-bulb-when, aeroplane-when, aeroplane-who, radio-when, radio-who, car-when, car-who, printing-press-who |
| `everyday-law` | us-states, us-voting-age, us-senators, us-house-seats, us-supreme-justices, us-presidents-as-many, us-supreme-court-cases-per-year, us-senators-per-state |
| `bad-decisions-history` | challenger-crew, titanic-strike, hindenburg-fire, chernobyl-reactor, bhopal-gas-leak, columbia-breakup, exxon-valdez, deepwater-horizon, lehman-bankruptcy, stock-market-crash |
| `grown-up-science` | menstrual-cycle-length, pregnancy-length, sperm-survival, body-water, cigarette-nicotine, standard-drink, coffee-caffeine, eggs-per-cycle, egg-chromosomes, thc-name |
| `crime-and-courts` | fbi-formed, supreme-court-justices, us-jury-size, death-penalty-age, lindbergh-kidnap, federal-judge-tenure, dea-name, speed-methamphetamine, juvenile-death-penalty-ban, brown-1954 |

## Authoring rules

- One `.jsonc` per pack, kebab-case ids, unique across the folder.
- Every shipped prompt carries `source` and at least two decoys; decoys must differ from the truth and aliases after `normalizeAnswer` (#410).
- The truth must be surprising enough to sound fake, checkable against a reliable source, and free of disputed claims; questions must be original (rule 10).
- Keep `question` ≤ 200 characters and `truth` ≤ 80 characters (the schema rejects longer ones).
- New packs extend this folder; keep the format `{ "id": "<kebab-case>", "prompts": [...] }`.
