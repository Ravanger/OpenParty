# Troubleshooting

Known traps in this repo, with the cause and the rule that keeps each one fixed.

## Vite 8 + Svelte Plugin Compatibility
- **Issue:** `optimizeDeps.esbuildOptions` deprecation warning
- **Cause:** `@sveltejs/vite-plugin-svelte` < 7.0.0 uses deprecated option
- **Fix:** Upgrade to `^7.0.0` (supports Vite 8's rolldown optimizer)
- **Reference:** `games/wit-clash/package.json`

## Colyseus Schema 5 is decorator-free
- **Rule:** Define state with `schema({ field: t.string().default("") }, "Name")` and extend with `BaseGameState.extend({ ... }, "Name")`. `experimentalDecorators`, `emitDecoratorMetadata`, `useDefineForClassFields: false`, Vitest `ts-transform` plugins and `oxc: false` were deleted. Do not reintroduce them.
- **Limits:** 63 fields per schema class; primitive collection elements are type names (`t.map("number")`).
- **Reference:** `packages/shared/src/schema/BaseGameState.ts`, `.AGENTS/docs/libraries/colyseus-schema.md`

## Two copies of `@colyseus/core` under the isolated linker
- **Symptom:** a hand-constructed transport (e.g. `new WebSocketTransport()`) cannot see the server's rooms; every join fails with `MatchMakeError: seat reservation expired` (#95).
- **Cause:** bun's isolated linker resolves the `core` <-> `ws-transport` peer cycle to two fixed points — core marks ws-transport an *optional* peer while ws-transport's core peer is *required* — so the store holds two copies of each under different peer hashes. A hand-built transport binds to the other core instance, whose `matchMaker` singleton has no rooms. No declaration layout avoids the split (eight tried in #256).
- **Fix:** the root `bunfig.toml` sets `[install] linker = "hoisted"` — one flat copy per version, so a static `WebSocketTransport` import shares the server's core and its `matchMaker`. Do not delete `bunfig.toml`; it is allowlisted in `scripts/checkConventions.ts` for exactly this reason.
- **Do not** "fix" this with `[install] peer = false`: it dedupes too, but drops auto-installed optional peers and silently breaks typecheck in five packages — their `@types/node` arrives through a d.ts chain (`@colyseus/core`'s `Server.d.ts` imports express's types, which reference node).
- **Phantom dependencies:** under hoisting, tsc, vitest and the runtime resolve undeclared packages from the flat tree. Whether a package declares its dependencies is enforced only by `check:boundaries` (which reads `package.json`) and knip, not by module resolution; configs and scripts outside knip's scan silently work with missing declarations.
- **Guard:** `packages/server/tests/colyseusCoreSingleton.test.ts` fails when a second `@colyseus/core` copy exists under any `node_modules` (nested ones included) or when packages that depend on Colyseus resolve it to different paths. If it fails, align the diverging version ranges and reinstall; do not delete the test.
- **Reference:** `bunfig.toml`, `packages/server/tests/createGameServer.test.ts`, `packages/server/tests/colyseusCoreSingleton.test.ts`, `.AGENTS/docs/libraries/colyseus.md` (Transports)

## Browser shows "Connection Error / Disconnected from server" on every load
- **Cause (was):** the component that starts a connection was mounted only after a connection existed, so nothing could ever connect.
- **Rule:** `AppRouter.screen` routes every non-connected status to the Welcome screen; errors render as a dismissible toast, never as a destination. Do not re-debug the backend for this symptom.
- **Reference:** `packages/game-ui/src/AppRouter.ts`

## Never mock the module under test
- **Rule:** Rule tests drive the real `GameRuntime` through `FakeHost` with the real `WitClashState`; room tests boot a real Colyseus server with `bootTestServer`; UI tests use a real state object through `StubRoom`. Mocking `colyseus` and the schema decorator hid real bugs twice (a missing player on join, a no-op schema serialiser).
- **Reference:** `games/wit-clash/tests/game/support.ts`, `packages/server/src/testing/index.ts`

## Svelte coverage and template text
- **Rule:** In `.svelte` templates, text mixing literal and interpolated values is written as one template literal: `{`Matchup ${vm.n} of ${vm.total}`}`, never `Matchup {vm.n} of {vm.total}`.
- **Cause:** The Svelte compiler emits `${vm.n ?? ''}` for each bare interpolation in mixed text. The unreachable `''` side shows up as an uncovered v8 branch. A template literal is known to be defined, so no fallback is emitted.
- **Guard:** `packages/config/tests/svelte.test.ts` compiles mixed, template-literal and single-expression text with the shipped preset, so a Svelte or preset change that alters the guards is noticed.
- **Biome:** `html.experimentalFullSupportEnabled` is on, so Svelte templates are linted and the old `.svelte` unused-import override is gone. Every `<button>` needs `type="button"` (`a11y/useButtonType`).

## A `$derived` that returns a schema instance never re-runs
- **Cause:** Colyseus mutates schema instances in place and `$derived` deduplicates by identity, so `$derived(state.matchups[i])` readers never update.
- **Fix:** Expose plain getters, or derive primitives and fresh snapshots (`[...state.items].map(...)`), as the viewmodels do.
- **Reference:** `docs/framework/README.md` (Reactivity)

## Production bundle shipped Svelte's dev runtime
- **Cause:** `resolve.conditions: ["browser", "development"]` applied to every mode.
- **Fix:** `development` is added only for `vite serve`; the build emits component CSS to a file. Both changes cut about 11 kB of JS from the bundle.
- **Reference:** `packages/config/src/vite.ts`

## UI integration tests and the global `WebSocket`
- **Cause:** Node's built-in `WebSocket` dispatches events jsdom's `Event` does not recognise, and `@colyseus/sdk` picks its WebSocket once, at import.
- **Fix:** `packages/game-client/test-setup.ts` (exported as `@openparty/game-client/test-setup`; used by game-client's own tests; the `uiTestConfig` preset adds it to `setupFiles` by default) hides the global while the SDK is first imported so it falls back to `ws`, and shims the storages.

## Tests used to read a stale `dist/` of workspace packages
- **Cause (was):** vitest resolved `@openparty/*` cross-package imports through `node_modules` to each package's `dist/`, so after editing e.g. `packages/core/src` you had to run `bun run build` before another package's tests would see the change (per-package runs use source; cross-package ones did not).
- **Rule:** the shared vitest preset (`shared()` in `packages/config/src/vitest.ts`) installs a `resolve.alias` mapping every `@openparty/*` export subpath to its package source, so tests never need a build first. `dist/` is still required for real consumers (launcher, dev server) — this only fixes the test path.
- **Rule:** both presets install the same svelte transform (`svelte({ emitCss: false })`). v8 coverage merges per-project maps by source location; if one project loaded a `.svelte.ts` file with a different transform (e.g. plain TS), its extra statements/branches show up as phantom uncovered lines and break the 100% thresholds.
- **Rule:** jsdom compiles `.svelte.ts` in Svelte's client mode, node projects in server mode, and `$state`/`$derived` class fields compile differently in the two modes. Do not assign `$state`/`$derived` in the constructor: Stryker wraps constructor statements, so the file no longer compiles when instrumented. Do not use a `$state` class-field initializer either: it leaves phantom uncovered items under the v8 per-project merge. Keep `$state` in a closure (like `createNow()` in `countdown.svelte.ts`) or use a `$derived`/`$derived.by` field initializer (like `OptionsReader.current`), and check both coverage (`bun run test:coverage`) and mutation (`bun run mutate:changed`).
- **Rule:** the UI (jsdom) preset resolves `@openparty/server/node`, `@openparty/server/probe` and `@openparty/server/testing` to `dist/`, not source (`JSDOM_DIST_ONLY`). jsdom uses Vite's client pipeline, which rewrites value imports of node: builtins as CJS interop; its remapped v8 items don't line up with the SSR-transformed ones from node projects and leave phantom uncovered lines (e.g. `node.ts` claimPort). A subpath whose source graph value-imports a node: builtin must be added to that list.
- **Reference:** `packages/config/src/vitest.ts` (`sourceAliases`, `JSDOM_DIST_ONLY`, `nodeTestConfig`), `packages/config/tests/vitest.test.ts`

## `scripts/game.ts` imports the launcher's built `dist/`
- **Cause:** the root dispatcher (`bun run games` / `launch` / `play` / `bots`) imports `ProcessGroup` and `CommandError` from the `@openparty/launcher` package entry, which resolves to `packages/launcher/dist/`, not source.
- **Rule:** with `OPENPARTY_SKIP_BUILD=1` (which skips the dispatcher's own build step), run `bun run build` first so the launcher's `dist/` exists; without it the import fails where a deep source import used to work.
- **Reference:** `scripts/game.ts`, `packages/launcher/package.json` (`exports`)

## StateView entries must be hidden before they are deleted
- **Cause:** `GameRoom` remembers every ref passed to `ctx.showTo` and re-adds it to a reconnecting client's view.
- **Rule:** call `ctx.hideFrom(playerId, entry)` before deleting a `.view()` entry from the state.
- **Reference:** `packages/server/src/rooms/GameRoom.ts`

## Replay timeouts differ from enter plus duration
- **Cause:** live phase timers run on a tick-quantized clock, so a logged timeout can differ from the nominal enter time plus `duration`.
- **Rule:** replay treats the logged timeout as authoritative but still calls a function `duration`, so its `ctx.rng()` draws stay in step with the live run. A `duration` that draws RNG must draw the same number of values on every call.
- **Reference:** `packages/core/src/replay/replay.ts`

## `room.state.players` can be undefined briefly
- **Cause:** a wire-level decode hiccup on large states can leave `players` missing for a moment (seen in CI).
- **Rule:** read it with `?.` inside `waitFor` and poll to the timeout instead of crashing the predicate.
- **Reference:** `packages/client-utils/src/claimName.ts`

## Svelte generics imports need a Biome suppression
- **Cause:** Biome does not see an import used only in a component's `generics="..."` attribute, so `noUnusedImports` fails unless the import carries a suppression comment.
- **Rule:** an added suppression line fails the `gates` job (hard rule 12), so a new generic component needs the `gate-change` label, or a design without a generics-only import.
- **Reference:** `packages/game-ui/src/components/Podium.svelte`, `scripts/checkGates.ts`

## A label does not reach a re-run job
- **Cause:** "Re-run jobs" replays the original event payload, so a label added since is invisible to it. The `pull_request` trigger's default types also leave out `labeled`/`unlabeled`.
- **Rule:** `gates` lives in `.github/workflows/gates.yml` (`pull_request_target`, workflow and scripts from the base branch), which triggers on label changes; adding the label starts a fresh run. Only a label the repository owner added counts (checked through the issue events API); a label added by anyone else is ignored. For any other job, push or close and reopen the PR instead of re-running. Never make a required job skip with `if:` (a skipped required check counts as passing), unless the job exists only for pull requests and is required only there (`gates`, `mutation`).
- **Reference:** `.github/workflows/gates.yml`, `docs/HOSTING.md`

## `bun.lock` conflict or a knip memory error
- **Rule:** on a merge or cherry-pick conflict in `bun.lock`, take one side (`git checkout --ours bun.lock`) and run `bun install` to regenerate it; never hand-merge it.
- **Rule:** knip's "Array buffer allocation failed" is a transient memory error; rerun `bun run check:unused` before investigating.

## Harmless output during `verify`
- **vitest:** `Failed to resolve dependency: svelte` warnings from `optimizeDeps`. Tests are unaffected; ignore them.
## A long drop shows `disconnected` while the seat may still be held
- **Symptom:** the UI shows `status === "disconnected"` and a `CONNECTION_LOST` toast after a network blip longer than the reconnect window.
- **Cause:** `reconnectTimeoutMs` (default 15000 ms) declares the connection lost on drop; every listener is detached and `status` does not move again, even if the SDK's own reconnect completes afterwards.
- **Rule:** the stored session is kept on purpose — `resume()` reclaims the seat later. Do not clear it (or call `leave()`) on the lost state.
