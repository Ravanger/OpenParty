# Bluff

A bluffing party game for 3 to 8 players, built on `@openparty/core` and `@openparty/server`.
Everything here is game rules; the lobby, room codes, reconnection and timers come from the framework.

**How to play** (same four steps the in-game sheet shows):

1. **Write a lie** — everyone answers the same trivia prompt with an answer that is neither the truth nor another player's fake.
2. **Vote on the truth** — look at the board and pick the answer you think is real; you cannot pick your own fake.
3. **The reveal** — the truth is revealed. Guessing it scores +2 (default); the author of a fake scores +1 (default) per player fooled.
4. **Scoring** — the final round is worth the `finalRoundMultiplier` (x2 by default). A perfect bluff — every other player picks your fake, needing 4+ players — adds `perfectBluffBonus` (+2 by default).

```
src/
  game.ts            createBluffGame({ prompts }) assembles the phases
  phaseNames.ts      PHASE constants, shared with the UI
  meta.ts            META: room name and player limits, browser-safe
  actions.ts         action payload schemas and the typed defineAction
  actionNames.ts     ACTION constants and ANSWER_MAX_LENGTH, shared with the UI
  options.ts         zod options schema: the single source of defaults and limits (+ GUESS_POINTS/FOOL_POINTS)
  state.ts           synced schema (the client contract) with the `.view()` private entries
  private.ts         server-only state: content, fakes, option authorship, votes, scores, award history
  answers.ts         normalizeAnswer: the comparable form of a free-text answer
  scoring.ts         settleRound: per-round awards (guess, fool, perfect bluff, final-round multiplier)
  awards.ts          the post-game ceremony (masterBluffer, bloodhound, easyMark, quickFibber)
  bestFake.ts        pickBestFake: the fake of the game
  tieBreaker.ts      needsSuddenDeath: the seated-tie check for the sudden-death round
  round.ts           Round: draws prompts, builds options, settles and writes the results
  isGameOver.ts      isFinished: true on the Results screen
  loadContent.ts     loads and validates the content directory (the declaration's `load`)
  content/           prompt-pack loader (.jsonc)
  phases/            one BluffPhase per file: Writing, Voting, Reveal, Results
ui/                  Svelte client, built on @openparty/game-client (see below)
gamePackage.ts       Bluff declared once (`defineGamePackage`): meta, definition, state class, is-finished, bot kit, terminal strategy and demo; the entry files stub over it
launch.ts            one-line stub: `launch(gamePackage)` from `@openparty/game-kit`
bots/cli.ts          one-line stub: `botsCli(gamePackage)`
terminal/play.ts     one-line stub: `play(gamePackage)`
terminal/demo.ts     one-line stub: `demoCli(gamePackage)`
server.ts            one-line stub: `serve(gamePackage)` loads the content, then starts the server
content/prompts/     host-editable .jsonc prompt packs, listed in content/provenance.json
```

## Rules

A game is `totalRounds` regular rounds, each

`Writing -> Voting -> Reveal`

followed by `Results` on the last regular round — or by one more `Writing -> Voting -> Reveal` when the lead is tied after it (see Sudden death). Every round is:

1. **Writing** (`writingSeconds`, 45 s) — a prompt is drawn from `content/prompts/` without replacement (the pool wraps when exhausted; the `contentRating` option filters it, see Options). Each player submits one fake answer. A fake that is the near-equivalent of the truth, an alias, or another player's fake — compared through `normalizeAnswer` — is rejected with a generic message ("Too close to something already on the board, try another"). A fake the room's text filter refuses is rejected with `CONTENT_REJECTED` and leaves the typed text in the box to fix or resend. The phase ends when every present player has submitted or the timer runs out.
2. **Voting** (`votingSeconds`, 30 s) — the truth and every submitted fake become anonymous, shuffled options, plus house decoys when the round is thin (see Edge cases). Authorship stays server-side; each player privately learns which option is theirs (`mine.myOptionId`) so they cannot vote for their own fake — and refuses the vote server-side too. Votes stay hidden until the reveal; the phase ends when every present player has voted or the timer runs out. A round with no playable fakes (no submissions and no usable house decoy) skips Voting and Reveal entirely and goes straight to the next round (or Results after the last one).
3. **Reveal** (`revealSeconds`, 20 s) — the truth is revealed (the option reads "The game"), each option's authorship is shown (a submitted fake shows its author, a decoy reads "House fake"), votes are counted, and points are awarded. See Scoring.
4. **Results** — the final scoreboard, then the awards ceremony and the Fake of the game, all written once on the Results entry. The host can play again (`PLAY_AGAIN`), which clears everything; everyone else sees a waiting status.

Every player joins at the lobby; the host starts with at least 3 players (max 8). The game does not start itself.

### Scoring

`settleRound` is pure: votes and option authorship in, awards out. Per round:

| Award | Base | Final round |
| --- | --- | --- |
| Guessed the truth | +2 | × `finalRoundMultiplier` |
| Voters caught in your fake (per vote) | +1 | × `finalRoundMultiplier` |
| Perfect bluff — a fake every eligible voter picked (≥ 3 eligible voters, i.e. 4+ players) | +2 on top | × `finalRoundMultiplier` |

The multiplier applies only to the last regular round (`roundNumber === totalRounds`); sudden-death rounds never get it. `perfectBluff` is set on the award whenever the condition is met — even when `perfectBluffBonus` is 0 — so the reveal can flag it. One entry covers both a truth guess and fooled voters.

### Awards (after the last round)

`Awards` are written once in `Results.onEnter`, in ceremony order, and each award with no data is omitted. Ties share the award; names come from the remembered roster.

- **Master Bluffer** — the most fooled votes across the game (each fake's votes counted per round, decoys excluded). Detail: `N votes received`.
- **Bloodhound** — the most truths found across the game. Detail: `N truths found`.
- **Easy Mark** — the most fake-votes cast by a player (players with fewer than two qualifying votes are omitted). Detail: `N votes cast for a fake`.
- **Quick Fibber** — the smallest enter-to-`SUBMIT_FAKE` time delta across the game, computed from the action log. Detail: `850 ms` (or seconds past a second).

### The fake of the game

`pickBestFake` walks the per-round award history and picks the fake with the most votes in a single round; cross-round ties go to the earliest round, and a fake with zero votes never wins. When nothing qualifies the record is absent. The chosen record maps to a synced `bestFake` (zero or one): the prompt, the fake's text, the author's remembered name ("House fake" for a decoy), and the vote count.

### Sudden death

After the final regular round, if two or more **seated** players are tied at the top of the scoreboard (`needsSuddenDeath`), the game plays one extra round instead of ending. Everyone writes and votes; only the tied contenders' points count (a non-contender's fake still lands on the board and their votes still read — no award, no reveal entry for them — and their rows stay in the scoreboard with whatever they had). The multiplier never applies and the ceremony only sees contenders' scores. A second tie is a shared win and the game ends — there is no third round. `suddenDeath: false` in the options disables the extra round entirely; `state.suddenDeath` tells clients the current round is the sudden-death one.

### Edge cases

- **Near-duplicate fakes**: `normalizeAnswer` strips diacritics, lowercases, drops punctuation and articles, folds number words one to twenty onto digits, and collapses whitespace. Letters and digits of any script are kept; a fake with none (only emoji or punctuation) is compared by its own text, whitespace collapsed. A fake that normalizes to the truth, an alias, or another fake is refused (with the generic message above — the check never reveals which one matched). Aliases declared on a prompt are accepted spellings of the truth for this check.
- **House decoys**: when the round is thin (fewer than three fakes submitted), the prompt's own `decoys` top it up, so the round always offers up to three fakes. Decoys are deduped against the truth, its aliases and the submitted fakes (after `normalizeAnswer`), carry no authorship (the author is nobody — they show as "House fake" at the reveal and score nothing for anyone), and are still votable. A decoy is eligible for Easy Mark and for the Fake of the game, but not for Master Bluffer. With `houseDecoys: false`, a thin round is skipped instead (Voting and Reveal are skipped entirely when nobody wrote a fake).
- **Leavers mid-round**: authorship is remembered when the options are built, so a leaver's fake option survives their leave and still scores at the reveal for their `hasLeft` scoreboard row; a leaver's cast vote is dropped (votes are settled only from players still present). A **disconnect is not a departure** — a reconnecting client keeps its vote and its own option — and a player who never left keeps everything. Pruning also triggers the below-minimum check.
- **Below minimum**: when fewer than 3 players are seated, the room returns to the lobby with a notice ("Fewer than 3 players were left, so the game ended."). Leavers rank below seated players on the scoreboard, and only seated players contend in sudden death.
- An action the server refuses (e.g. a duplicate submission or a vote for an unknown option) lands in `lastServerError` and leaves the draft alone.

`filterLevel` drives the room's text filter: fakes are checked through `textFilterMiddleware` (declared as `textFields: ["text"]` on `SUBMIT_FAKE`). At `moderate` slurs and profanity are refused; `strict` also refuses mild terms; `off` checks nothing. A refused fake is rejected with `CONTENT_REJECTED` and the fixed core message, and each refusal increments the synced `rejectedTexts` counter, which resets when the room returns to the lobby.

## Options

Host-tunable in the lobby (`SET_OPTIONS`); `BluffOptionsSchema` is the single source of defaults and limits (the schema parses the client's `state.options` JSON too).

| Option | Default | Range / values | Meaning |
| --- | --- | --- | --- |
| `rounds` | 3 | 1 to 10 | Regular rounds played before Results |
| `writingSeconds` | 45 | 10 to 300 | Writing phase length |
| `votingSeconds` | 30 | 5 to 120 | Voting phase length |
| `revealSeconds` | 20 | 1 to 60 | Reveal phase length |
| `filterLevel` | `moderate` | `off`, `moderate`, `strict` | Room text filter for fakes (and joins) |
| `contentRating` | `any` | `any`, `family` | Which prompts a game may offer; `family` never draws a mature prompt |
| `houseDecoys` | `true` | boolean | Top up a thin round with the prompt's own decoys so there are three fakes |
| `finalRoundMultiplier` | 2 | 1 to 3 | Multiplier applied to every award in the final regular round (never to sudden death) |
| `perfectBluffBonus` | 2 | 0 to 5 | Flat bonus for the author of a perfect bluff (also multiplied by the final-round multiplier) |
| `suddenDeath` | `true` | boolean | Extra sudden-death round when the lead is tied after the final round |

Setting `finalRoundMultiplier` to 1 and `perfectBluffBonus` to 0 restores the flat game. The points constants (`GUESS_POINTS`, `FOOL_POINTS`) live in `src/options.ts` and are shared by the game and the in-game explainer sheet.

## State contract

`BluffState extends BaseGameState` (`phase`, `roomCode`, `phaseEndsAt`, `phaseDurationMs`, `pausedAt`, `serverNow`, `spectatorCount`, `options` (JSON string of the schema), `notice`, `minPlayers`, `maxPlayers`, `canStart`, `players`). Game-specific fields:

| Field | Type | Notes |
| --- | --- | --- |
| `promptText` | string | The current round's question |
| `roundNumber`, `totalRounds` | number | 1-based current round; the game's regular-round count |
| `choices` | `BluffOption[]` `{ id, text, votes, authorName }` | Empty until Voting; `votes`/`authorName` stay zero/blank until Reveal |
| `truthRevealedId` | string | The truth option's id; empty until Reveal |
| `votesCast`, `votesExpected` | number | Public vote progress |
| `progress` | `map<playerId, boolean>` | Players who submitted this round |
| `results` | `RevealEntry[]` `{ playerId, name, roundPoints, fooledCount, guessedTruth, perfectBluff }` | Per-round awards written on Reveal |
| `scoreboard` | `ScoreEntry[]` `{ playerId, name, score, hasLeft }` | Written on entering Results; seated players first |
| `awards` | `Award[]` `{ id, title, winnerNames[], detail }` | The awards ceremony; empty until the final Results |
| `bestFake` | `BestFake[]` `{ text, authorId, authorName, promptText, votes }` | Zero or one; the fake of the game |
| `rejectedTexts` | number | Filter refusals this room; reset on return to lobby |
| `suddenDeath` | boolean | True while the round in progress is the sudden-death round |
| `mine` | `map<playerId, PlayerPrivate>` (`.view()`) | Per-owner: `myOptionId` (your own option) and `myVote` (your cast vote) |

`mine` is `.view()`-only. There are no targeted game-data messages; read `state.mine[playerId]`. Only `ERROR` is sent to a single client.

## Actions

Names are in `ACTION` (`src/actionNames.ts`); a new one needs a zod schema in `src/actions.ts` and an entry in a phase's `actions`.

| Action | From | Phase | Payload |
| --- | --- | --- | --- |
| `SUBMIT_FAKE` | player | Writing | `{ text: 1 to 200 chars, trimmed }` (`textFields: ["text"]`) |
| `CAST_VOTE` | player | Voting | `{ optionId }` |
| `PLAY_AGAIN` | host | Results | none; resets everything for a fresh game |

Plus the framework's built-ins: `START_GAME` (lobby, host), `SET_OPTIONS` (lobby, host), `KICK_PLAYER` (host, any phase), `END_GAME` (host, any phase outside the lobby), `PAUSE_GAME`/`RESUME_GAME` (host, any phase outside the lobby), and the host-only `EXPORT_REPLAY` (the Export replay button on Results).

## Content

The prompts live in `content/prompts/`, one `.jsonc` pack file per theme, shaped `{ "id", "prompts": [{ "id", "question", "truth", "rating"?, "aliases"?, "decoys"?, "source"? }] }`. Pack ids and prompt ids are lowercase kebab-case and unique across every file; the loader reads the packs in name order. The shipped library is 141 prompts in 16 packs — 111 family-rated across 13 packs (`animals`, `geography`, `history`, `plants`, `surprises`, `human-body`, `history-oddities`, `food-and-drink`, `science-and-space`, `words-and-names`, `sports-and-games`, `inventions`, `everyday-law`) and 30 mature-rated across 3 packs (`bad-decisions-history`, `grown-up-science`, `crime-and-courts`).

A good prompt has a truth that is surprising enough to sound fake — anyone who knows the answer breaks the bluffing, so school trivia with known answers does not belong here. Every shipped prompt carries a `source` (a book, a museum page, a standard) so a disputed truth can be checked, and at least two decoys. `contentRating: "family"` never draws a mature prompt; `loadContent` refuses to start with fewer than 6 prompts overall or fewer than 6 family-rated ones. Format and quality bar, the family/mature bar, the pack convention (a shipped pack is all mature or all family) and the authoring rules: `content/prompts/README.md`.

## Playtesting alone

```bash
bun run launch bluff --bots   # dev stack + your room; 3 bots join once you enter your name
bun run bots bluff ABCD 3     # add 3 bots (1 to 7) to a room you already created
```

You are the host: press Start Game (3 or more players, bots included). The bots write fakes and vote on their own (they score options on shape and length and vote for the best fit with a skill probability). For another number of bots use `bun run launch bluff --bots=N` (1 to 7); `bun run bots bluff` takes `--endpoint` and `--api-port`. Ctrl+C removes the bots.

```bash
bun run launch bluff --demo   # watch-only room: bots play one game, the browser opens its TV view
```

`--demo=N` sets the bots (2 to 7, default 3) plus a host bot. Nobody can take a seat; the TV stays on the final results. Ctrl+C stops it. Not combinable with `--bots`.

## Play in the terminal

```bash
bun run play bluff             # host a room; 3 bots join; uses the server on 2567/3001 or starts its own
bun run play bluff --join=ABCD # join a room as a normal player
bun run bots bluff ABCD 3      # add 3 bots (1 to 7) to a room you already created
bun run demo bluff             # all-bot game on its own server, narrated; prints PASS/FAIL
                               # (--bots N bots, 2 to 7, default 3)
```

You answer by typing: a fake at the writing prompt (`/q` quits it), a number for your vote, `q` at any menu. `play` takes `--bots=N` (0 to 7), `--name=You`, `--endpoint=ws://host:2567 --api-port=3001`. `demo` runs the declaration's `demo` field through `demoCli`: a host bot plus N bots play alone on their own server, narrated by `Narrator` (the round header with the final-round multiplier, the sudden-death line, the reveal points with the perfect-bluff tag, and the awards plus the Fake of the game at the end), which checks that every final score equals the points shown in the reveals and that no bot action was refused.

## Client (`ui/`)

```
main.ts    builds the GameConnectionManager<BluffState> (storagePrefix "bluff"), resumes, mounts App;
           `?replay` in the URL instead mounts the offline replay viewer through `mountReplayIfRequested`
           with no manager (no server connection)
ReplayApp.svelte   the viewer wrapper: the shared ReplayViewer over the game's PHASE_SCREENS
App.svelte  screen router (`createAppRouter` + the shared `GameShell`), which also owns the error toast,
            the "reconnecting" indicator and the leave / end-game controls outside the lobby
screens/    Lobby, Writing, Voting, Reveal, Results, Welcome, JoinNextRound, each with a waitingLabel for
            mid-game joiners and a banner shown briefly on phase entry (registered in ui/screens/index.ts)
viewmodels/ one viewmodel per game screen (the shared lobby settings, the final-round suffix helper and
            the how-to-play steps live alongside them)
howToPlay.ts    the four-step sheet and the content-rating line shown in the lobby and Writing screen
```

- Lobby, controls and phase routing come from `@openparty/game-ui`: `AppViewModel` is an `AppRouter` that only adds the phase routing, and the shared `GameShell` renders the wordmark, the welcome screen, the join-next-round screen and the controls. A seat with `isActive === false` outside the lobby gets `JoinNextRound`: the current phase and the scoreboard, read-only, plus the name input when the seat has no name yet. Any non-connected status shows `Welcome`; a kick leaves its error in the toast.
- The lobby renders the shared `LobbyScreen` with a `LobbySettingsViewModel` built from `BluffOptionsSchema` (the host tunes every option, everyone else reads them), plus a content-rating line and the shared how-to-play sheet (always available, carousel on the TV, button hidden for spectators).
- Viewmodels read `manager.state` (typed `BluffState`) and `state.mine.get(manager.playerId)`; actions go through `manager.sendAction(ACTION.X, payload)` with the constants and payload types from `src/actionNames.ts` / `src/actions.ts`.
- The client never recomputes rules. Scoring numbers flow from `options.ts`; the reveal and results read `state.results`, `state.scoreboard`, `state.awards` and `state.bestFake` as published.
- Writing shows your own fake locked in once you submit, a rotating one-line tip (by round), the sudden-death banner, and a one-line how-to-play reminder; the fakes are capped at `ANSWER_MAX_LENGTH` (200 chars) and a refused submission keeps the draft. Reveal stages the truth and each option in (taped cards), announces the result in a polite `role="log"` region, and shows confetti for the truth step and perfect bluffs; the `x2` suffix in the heading rides `finalRoundSuffix`. Voting marks your own option with an sr-only "yours" descriptor; authorship is never rendered until the reveal. Results shows the podium (with the "Won the sudden death" chip for a sudden-death winner), the awards ceremony, the fake-of-the-game card, then the scoreboard. All of it renders large in the TV layout.
- Replay viewer: open the client with `?replay` in the URL to get the shared `ReplayViewer` instead of the game — no manager is built, so no server connection is ever opened. It takes `PHASE_SCREENS`, `BluffState` and the title "Bluff replay". Pick an exported bundle file (the JSON the host downloads from Results) and step through it with previous/next, play/pause auto-advance or the scrubber; each snapshot renders that phase's own screen read-only (`isSpectator`, no seat). The snapshot is the final state of the phase being left, so its timer counts down from at most 1s and reads 0 almost immediately. A malformed file shows the viewer's error instead of a screen, and a phase without a `PHASE_SCREENS` entry gets a fallback line.
- On Results, the host sees an **Export replay** button next to play again: it sends the host-only `EXPORT_REPLAY` request through `manager.exportReplay()` and downloads the bundle as `bluff-replay.json`. A refusal is remembered in `lastServerError` like any rejected action.

## Accessibility

- Contrast: every `color`/`background` pair set in `ui/` meets WCAG AA (4.5:1 for text, 3:1 for large text), computed from the tokens of `ui/app.css` over the game-ui theme contract — enforced by `tests/contrast.test.ts` (checked pairs: the audit cannot pass with fewer than 6). Scope: pairs declared within the same rule are checked (no cascade), and values that do not resolve statically are skipped — nested variables, gradients, undefined custom properties.
- Reduced motion: no `transition` or `animation` exists outside a `prefers-reduced-motion: no-preference` block anywhere in `ui/`, no Svelte motion directives exist, and the phase banner stays static under `reduce` (`display: grid; opacity: 1` — Bluff shows the stamp instead of hiding it) — enforced by `tests/reducedMotion.test.ts`. Scope: CSS declarations in `<style>` blocks; `scroll-behavior` is not used.
- Focus: on an in-room phase change, focus moves to the new screen's main heading (`h1` or `h2`), every phase screen renders one with `tabindex="-1"` (ScreenTitle on Writing and Voting, the round heading on Reveal, the headline on Results), except on the initial mount and while a form field holds its own focus — enforced by `tests/App.test.ts`.
- Screen readers: phase changes are announced through a persistent `role="log"`/`aria-live="polite"` region carrying the phase banner text; the visual banner stays `aria-hidden` (`tests/App.test.ts`). The vote is announced once, in the lock-in line (the running tally is plain text, not a live region), and the reveal result in one polite `role="log"` region — enforced by `tests/screens/Voting.test.ts` and `tests/screens/Reveal.test.ts`.
- The own-option chip stays out of the accessible name: the visible "yours" is `aria-hidden` and an explicit `sr-only` descriptor ("This is your own") rides the button (`tests/screens/Voting.test.ts`).
- TV: TV text scales through the contract's `--fs-*`/`--scale` tokens (no raw sizes in `main.tv` rules), the game contributes no `overflow` to `main.tv`, and the header and game view keep the overscan-safe viewport-relative padding (7vw/7vh, 7vw/6vh) — enforced by `tests/TvCss.test.ts`.

## Tests

```sh
cd games/bluff && bun run test      # or: bun run test:all from the same folder
```

`bun run test` runs the **bluff** jsdom project (`tests/` excluding `tests/game/`, `tests/bots/` and `tests/terminal/`): viewmodels against a real `BluffState` through `StubRoom`, screens with Testing Library, and `tests/ui.integration.test.ts` (the whole App driven through each phase by a `StubRoom`). `bun run test:all` runs both projects — the **bluff-game** node project (`tests/game/` rules via `Table extends TestTable` and the `integration.*` files over `bootTestServer`, `tests/bots/` and `tests/terminal/` strategies) plus the **bluff** jsdom project — which is what `bun run verify` runs.

The shipped library is pinned by `tests/game/content.test.ts` (count, packs, ids, sources, decoys, limits, no truth in its own question, family/mature packs stay all-mature-or-all-family, and 200 seeded `contentRating: "family"` draws never offer a mature prompt). The property test in `tests/game/scoring.property.test.ts` (fast-check, seeded) keeps the scoring invariants believable across arbitrary legal inputs. `tests/TvCss.test.ts`, `tests/contrast.test.ts` and `tests/reducedMotion.test.ts` are the accessibility audits. `tests/game/integrationSupport.ts` holds the shared helpers.
