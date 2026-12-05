# @openparty/bluff

## Responsibility

The bluffing party game: rules, UI screens, content and entry points, built only on the framework packages. A fake answer per player against a hidden-truth prompt; vote on which option is real.

## Never put here

- Reusable framework code (move it to the matching `packages/` package and file a gap issue).
- Imports from other games.

## May import

- Runtime: `@openparty/bots`, `@openparty/content`, `@openparty/core`, `@openparty/game-client`, `@openparty/game-kit`, `@openparty/game-ui`, `@openparty/shared`, `@openparty/terminal`
- Dev: `@openparty/config`, `@openparty/server`

## Public entry points

- No `exports`. `gamePackage.ts` declares the game; the entry files stub over it: `server.ts`, `launch.ts`, `bots/cli.ts`, `terminal/play.ts`, `terminal/demo.ts`.
- Content: `content/prompts/*.jsonc` packs, listed in `content/provenance.json`.

## Tests

`tests/game/` (rules, `Table extends TestTable`; `integration.round.test.ts` / `integration.reconnect.test.ts` over `bootTestServer` via `integrationSupport.ts`; `scoring.property.test.ts`, fast-check seeded), `tests/bots/` and `tests/terminal/` (strategies, a full PlaySession game against an in-process server); all of those run under the node `bluff-game` project. The `bluff` jsdom project runs the rest of `tests/`: viewmodels and screens through `StubRoom`/Testing Library, `tests/ui.integration.test.ts`, and the accessibility audits (`contrast.test.ts`, `reducedMotion.test.ts`, `TvCss.test.ts`, `App.test.ts`). `bun run test` runs the jsdom project only; `bun run test:all` runs both.
