# OpenParty: game author guide

You describe a game as data: phases, the actions players may send in each phase, and optional timers.
The framework supplies the lobby, room, roster, reconnection, timers and wire protocol.

Dependency direction: `games/* -> @openparty/server -> @openparty/core -> @openparty/shared`. Inside a game, `check:boundaries` also keeps `src/` free of `@openparty/game-ui`, `@openparty/game-client`, `@colyseus/sdk` and `svelte`, and `ui/` free of `@colyseus/*` server pieces and `node:*`; it scans the game and package root `.ts` files (entry files, configs, setups) as well as `src`, `tests`, `ui`, `bots`, `terminal` and `scripts`.

Known traps (build, coverage, reconnects, Schema 5): [troubleshooting.md](troubleshooting.md).

**Security:** What the framework protects and what it does not: [threat model](../security/threat-model.md).

**Design:** Six architecture decisions that explain why the framework is shaped this way: [ADRs](../adr/).

## Scaffolding a new game

Start from the built-in template instead of hand-wiring packages:

```sh
bun run new <slug>                     # e.g. bun run new word-war
bun run new <slug> --name "Word War"    # override the display name only
```

This writes a complete, working, fully-tested game to `games/<slug>/` — package config, a small wave-based
ruleset (two phases, `Waving` and `Results`), a Svelte client, a terminal client, bots and one game declaration
(`gamePackage.ts`) whose entry files are one-line stubs over it — then runs `bun install` so it is ready to play. It targets this monorepo only: it finds the repo root by walking
up to the nearest `package.json` whose `workspaces` include `games/*`, and fails with a clear error otherwise.
Then run `bun run launch <slug>` to start the server and dev client; the build step happens automatically. The
command also updates `bun.lock` for the new workspace — commit it together with `games/<slug>/`.

The slug must be kebab-case starting with a letter (`[a-z][a-z0-9]*(-[a-z0-9]+)*`), not a reserved name
(`list`, `launch`, `play`, `bots`, `dev`, `host`, `prod`), and there must be no existing `games/<slug>/`. It
must also not collide with the workspace: `@openparty/<slug>` may not be an existing package name, and
`<slug>`/`<slug>-game` may not be another game's vitest project names.
Every other name is derived from the slug:
package `@openparty/<slug>`, room `<slug>` with dashes as underscores, plus PascalCase, camelCase and a spaced
display name (override the display name with `--name`).

Once it runs, replace the wave ruleset in `games/<slug>/src/` with your own game; the phases, actions, state, UI,
terminal, bots and the declaration are small, self-contained files you can edit. The rest of this guide explains how each piece works.

Each game describes itself once in a `openparty` key of its own `package.json`, which `bun run games` and the
interactive picker read — adding a game needs no edit to dispatch code:

```json
"openparty": { "name": "WitClash", "description": "A word-prompt party game for 3 to 8 players", "icon": "🧠" }
```

`name` and `description` must be non-empty; `icon` must be exactly one emoji grapheme (a multi-code-point emoji
like a family is fine, two emojis are not). The template ships the key with the display name already filled in. A
game with no manifest still lists under its package name; a malformed manifest is reported on stderr and the game
falls back to its package name too. Player counts are not part of the manifest — `defineGame` already requires
`minPlayers`/`maxPlayers`.

## Concepts

### Phases
A game is a set of named phases. `Lobby` is reserved and built in. `startPhase` is where `START_GAME` goes.
Each phase may declare `onEnter`, `duration` + `onTimeout`, `onTick`, `onRosterChange` and `actions`.
Move between phases only with `ctx.transition("Name")`; it is queued and applied after the current hook returns.
Transitioning to the current phase re-enters it and restarts its timer.
`ctx.returnToLobby()` calls `onReturnToLobby` and enters `Lobby`.

### Actions
An action is a client message `{ type: "SCREAMING_SNAKE_CASE", ...fields }`.
Declare it in the phase that accepts it: `from` (`"host"` or `"player"`, where `"player"` means any active player including the host),
a zod `payload` schema that validates the whole action object, and a `handler`.
The envelope is flat and capped at 32 top-level keys (more is `INVALID_ACTION`). `type` is reserved for the
action name: do not declare it in a payload schema, and `sendAction` refuses to send a payload that carries a
`type` field. Write payload schemas that keep unknown keys out of your handler: plain `z.object` strips them
(the default — dispatch parses the whole envelope, so a strict schema would also reject the reserved `type`),
while `z.looseObject` passes them through and should be avoided. An action with no fields uses
`EmptyPayloadSchema` from `@openparty/core` instead of writing `z.object({})`; and to end the game back in
the lobby, put `playAgainAction()` (host-only, empty payload) in your own end phase under your own action name.
An action can declare its own token bucket, `rateLimit: { rate, burst }` (rate in actions per second, burst the tokens
it holds at once), instead of spending the room's shared per-player ACTION budget — for a fast real-time action such as
a tap, which then no longer drains the budget of slower actions. `defineGame` rejects a rate that is not a finite number
`> 0`, a burst that is not an integer `>= 1`, and either above the server ceiling (`ACTION_RATE_LIMIT_CEILING`: 100/s,
burst 200). An action without `rateLimit` keeps the shared bucket (default 10/s, burst 20). An audience action
(`from: "audience"`) declares it the same way, and each spectator holds its own bucket per action.
Every rejection is sent only to the sender as `ERROR { code, message, action }`:

| Code | Cause |
|---|---|
| `INVALID_ACTION` | malformed envelope (including more than 32 keys), or payload failed its zod schema |
| `UNKNOWN_ACTION` | no such action in any phase |
| `WRONG_PHASE` | action exists, but not in the current phase |
| `UNAUTHORIZED` | role check failed (for example a guest sent a host action) |
| `NOT_ACTIVE` | the sender is waiting for the next round |
| `CONTENT_REJECTED` | free text failed the room's text filter: an action's declared `textFields` (via `textFilterMiddleware`; the message is the fixed core string `CoreStrings.contentRejected`) or a player name via `SET_NAME` (the message is the filter's fixed per-level reason). A join with a filtered name is refused with close code 4405 instead |
| `NOT_ENOUGH_PLAYERS` | `START_GAME` below `minPlayers` |
| `NOT_ALLOWED` | game rule; use `ctx.reject("NOT_ALLOWED", "why")` in a handler |
| `NAME_TAKEN` | `SET_NAME` with a name another seat already has (compared trimmed and case-insensitively); the seat keeps its name |
| `KICKED` | pushed to a player the host removed, just before the connection closes |
| `INTERNAL` | only ever the answer to a request: a hook threw while handling the action |
| `GAME_PAUSED` | the room is host-paused; every action but the pause controls and `END_GAME` is refused until it resumes |
| `NOT_CONNECTED`, `CONNECTION_LOST`, `BAD_REPLY`, `ROOM_NOT_FOUND` | client-side only, never sent by the server: no room joined, the request or connect failed in transit, the reply was not an `ActionResult`, the typed room code is unknown ("Game code not found") |

#### Awaiting an action's outcome
`room.send("ACTION", action)` is fire-and-forget; rejections arrive as `ERROR` pushes.
`room.request("ACTION", action)` additionally resolves with an `ActionResult` (from `@openparty/shared`): `{ ok: true }` or `{ ok: false, error }`
where `error` is the same `ServerError` that was pushed (the first rejection if the handler rejected several times).
`runtime.dispatch(playerId, raw)` returns that first rejection (or `undefined`), so a host can build the answer.

```ts
const result = await room.request<unknown, ActionResult>(ClientMessage.ACTION, { type: "PRESS" });
if (!result.ok) showToast(result.error.message);
```

### Synced state vs private state
`ctx.state` is synced to every client (a Colyseus schema in production). It always has `phase`, `phaseEndsAt`
(epoch ms, `0` when the phase has no timer), `phaseDurationMs` (the duration of the active phase in ms, `0` when it has no timer) and `canStart` (true in the Lobby while `START_GAME` would be accepted). `ctx.priv` is server-only: put secrets there (who wrote what, who voted for whom).
Per-player private data (a hand of cards, your own prompts) belongs in `state`, in a part tagged `.view()`,
and is revealed with `ctx.showTo(playerId, ref)` / `ctx.hideFrom(playerId, ref)`. Prefer this over sending messages:
clients stay reactive and the server re-applies the views when a player reconnects.
`ctx.send` / `ctx.broadcast` are for one-off events.

### Players are keyed by `playerId`
A stable client-generated id, persisted by the client. Use it for every map you keep (`priv`, scores).
`sessionId` is a server detail you never see. `ctx.players()` returns every seat, `ctx.activePlayers()` the connected,
ready, active ones, and `ctx.player(id)` one seat.

### Spectators
`PlayerInfo` and every `ctx.players()` list cover seated players only. Spectators (join option `spectator: true`) never count
towards `minPlayers`, `maxPlayers` or auto-start.

### Audience
An action can be declared `from: "audience"` instead of a role: it is sent by a seatless sender identified by an opaque
`audienceKey` string and dispatched through `runtime.dispatchAudience(audienceKey, raw)` rather than `dispatch`. The key only
identifies the sender — to middleware, rejections and the action log (`senderId`) — and is never persisted; audience identity
lives in memory for the room's lifetime.

The handler receives an `AudienceActionContext`: like `ActionContext` without `playerId`, plus `audience: AudienceScope` with a
single method, `once(scope)`. It returns `true` the first time that key uses that scope and `false` afterwards — count one vote per
audience member per option without any per-member state (write the counts into synced state as plain counters). The host clears
every scope when the phase changes (`RuntimeHost.audienceOnce`, cleared in `notifyTransition`), so a new round accepts fresh votes.
The host-side implementation is the exported `AudienceScopes` class (from `@openparty/core`): `once(audienceKey, scope)` and `clear()`, shared by `FakeHost`, `ReplayHost` and the server room.

Refusals mirror the player path: a seated player who sends an audience action gets `NOT_ALLOWED`; an audience key that sends
anything but an audience action gets `UNAUTHORIZED`. Payload validation, middleware and the failure policy are identical to
`dispatch` — an audience action can declare `textFields`, which `textFilterMiddleware` checks exactly as for a player action.
In replay, an entry whose sender is not in the recorded roster is re-dispatched through `dispatchAudience` (legacy
logs without a roster keep player dispatch).

On the server, spectators are the audience. A seatless connection may send `ACTION` only for an action declared
`from: "audience"` in the current phase; anything else (a player action, a built-in, an action of another phase) gets the
same `UNAUTHORIZED` spectator refusal as before audience actions existed. The audience key is the spectator's join
`playerId`: once-scopes survive that connection dropping and reconnecting within the phase, and are cleared on a phase
change, not on disconnect. Spectator actions draw from the same ACTION rate-limit bucket as a seat, keyed by that join
`playerId` (under an `audience` namespace, so it can never collide with a seat holding the same id), so a reconnect
cannot reset it either; the buckets are freed when the spectator leaves, after the seat reconnection window for an
abnormal drop. Audience identity is in-memory and unauthenticated — a client that rotates its join `playerId`
gets fresh scopes — so audience votes count participation, not commitments.

### Host controls
The runtime handles these host-only actions for you; do not declare them (`defineGame` rejects the names):

- `START_GAME` (Lobby), see Lobby below.
- `KICK_PLAYER { playerId }`: any phase, not yourself; `playerId` is validated as a player id (a malformed or oversized one gets `INVALID_ACTION`, an unknown but well-formed one the "no such player" refusal). The host implementation removes the seat, then `onRosterChange` runs. The ban is per `playerId` and per the kicked seat's secret hash: a kicked client that rejoins with a fresh id but its stored secret is refused with `KICKED_REJOIN` too (IPs are not used — they are shared on a LAN). A player who leaves normally can rejoin.
- `SET_OPTIONS { ...partial }`: Lobby only. If the game declares no `definition.options` schema, it rejects any key but `type` (`INVALID_ACTION`); a room for such a game also refuses create options. Otherwise the partial is merged into the current options and validated, then published; a failed parse or a result whose JSON is longer than `MAX_OPTIONS_JSON_LENGTH` is `INVALID_ACTION` and keeps the previous options. `ctx.options` reflects the new value. When the game declares an options schema, both paths resolve through core's `resolveGameOptions(definition, raw)` — the one options contract, returning `{ ok: true, options }` or `{ ok: false, reason: "unexpected" | "invalid" | "too-large" }`; each caller keeps its own failure channel (create closes with `INVALID_OPTIONS`, `SET_OPTIONS` rejects the action). For a schema-less game the no-keys guard stays inline in `Lobby.setOptions` against the **sent** keys (the merge can carry non-empty current options), while create reaches it through the resolver.
- `END_GAME`: any phase but the Lobby (`WRONG_PHASE` there). It runs `onEndGame(ctx)`, where a game can set a notice for the players, and then returns everyone to the Lobby as `ctx.returnToLobby()` does (`onReturnToLobby` runs, waiting joiners are let in). The hook cannot veto it.
- `PAUSE_GAME`: any phase but the Lobby (`WRONG_PHASE` there); a no-op while already paused. It freezes the current phase's deadline timer, its ticks and every queued action, and writes the pause instant to `state.pausedAt` (0 while the room runs). Clients read that one field: the countdown clamps to it and game-ui shows the "Paused" overlay from it. A pause that outlasts `MAX_PAUSE_MS` (30 minutes, exported from core) is treated as an abandoned game: the runtime ends it to the Lobby with a notice.
- `RESUME_GAME`: any phase but the Lobby (`WRONG_PHASE` there); a no-op while running. It shifts `phaseEndsAt` by exactly the paused time and clears `state.pausedAt`, so the phase resumes with no gap and clients lose no remaining time.

Host migration runs while a room is paused (a dropped host promotes the next seat, who can resume), and a paused room stays open to token reconnects; the returning client's snapshot carries `pausedAt`.

The first seat of a room is host by acquisition. After that, when the current host is not connected — or no seat holds the role any more (their seat was removed) — the runtime migrates it to one of the connected seats, in seat order, per `definition.hostMigration`:

- `"next-seated"` (the default): the first connected seat that is active and ready, else the first connected ready seat, else the first connected seat — the historical behaviour.
- `"oldest"`: the first connected seat regardless of ready or active.
- `"random"`: one drawn with the room's seeded RNG, so a replay makes the same draw.
- `"none"`: nobody — the room stays host-less until the old host returns; if their seat is removed (reconnect window expired, kicked) it stays host-less, and there is no recovery.
- A `HostPicker` function `(candidates, rng) => playerId | undefined` for a game-defined pick among the connected seats; returning `undefined` leaves the room host-less like `"none"`, and an id that is not among the candidates is ignored (the current host stays in place).

Migration runs before the phase's `onRosterChange`, so the hook sees the new role.

### Roster changes and mid-game joiners
Joins, leaves, disconnects, reconnects and ready changes call the current phase's `onRosterChange(ctx)`.
Use it to re-check completion ("everyone has answered") so a leaver cannot stall the game.
For minimum-player guards use `seatedCount(ctx)` / `isBelowMinimum(ctx, min)` — they count active and ready seats including briefly disconnected ones, so a dropped connection does not end the game — and `departedIds(ids, ctx)` for the ids that lost their seat; all three only report. `endIfBelowMinimum(ctx, min, notice)` is the standard reaction: below the minimum it sets `state.notice` to your message and queues the return to the lobby (applied when the current dispatch drains). For per-player entries in a synced map use `ensureMine(ctx, mine, playerId, create)` (creates and reveals a missing entry), `resetMine(ctx, mine)` (hides every entry and empties the map) and `pruneMine(ctx, mine, ids)` (hides and removes the entries whose ids lost their seat; returns those ids). To keep names across rounds hold a `RosterLedger` in your private state: `ledger.remember(ctx)` records every seat's name and adds active ready players to the participants, `ledger.nameOf(ctx, id)` is the seat's current name else the remembered one, and `ledger.participantIds` / `ledger.rememberedNames` read both lists; leavers stay until you call `ledger.drop(id)`, or `ledger.clear()` for a fresh game.
Someone who joins mid-game is seated but not active, so they spectate and their actions get `NOT_ACTIVE`.
Call `ctx.activateWaitingPlayers()` at a natural break in your game to let them in. It activates only ready seats (seats that have set a name);
an unnamed seat stays waiting, and in the Lobby a seat that sets its name is activated at once.
A seat that joined the Lobby is active, but when the game leaves the Lobby (`START_GAME` or auto-start) every seat that is still unnamed is benched (`RuntimeHost.benchUnreadyPlayers`) and waits for the next activation.
After a player reconnects, `onPlayerSync(ctx, playerId)` runs so you can resend their private messages.

### Join control
A game declares an optional synchronous `canJoin(input): CanJoinResult` on the definition to gate every join — including spectators and creation joins (there is no separate `canCreate`; creating a room joins through `onJoin`). The input carries `playerId`, the proposed `name`, the `spectator` flag, the client's `joinData` (string/number/boolean values) and the current `roster`. Return `{ ok: true }` to admit, or `{ ok: false, code, message }` to refuse with a game-authored message (for example `code: "ROOM_LOCKED"`); the refusal is not an `ErrorCode`, it is shown to the joining client as-is. The hook must be synchronous — core stays deterministic and Colyseus-free, so external auth stays out of it.

The client sends `joinData` with `manager.join(code, { joinData })`: at most 8 keys, keys up to 32 characters, string values up to 256 characters (numbers and booleans unbounded) — enforced by `JoinOptionsSchema`. It is a one-shot per join: the framework never stores or logs it (it may hold a password), so it is not resent when a client resumes after a reload.

The runtime evaluates it through the pure `evaluateJoin(definition, input)`: no hook accepts; a refusal message is trimmed and capped at 200 characters; a throwing hook yields the generic refusal `{ ok: false, code: "JOIN_REFUSED", message: "You cannot join this room." }` instead of crashing the join.

The server enforces it in `GameRoom` on every join — after the kicked and watch-only checks, before a seat is given out; a reload-rejoin of an already-seated player skips the hook. A refusal closes the connection with close code 4403 (`CLOSE_CODES.JOIN_REFUSED`) carrying the game's message:

```ts
canJoin: (input) =>
  input.joinData.password === "sesame"
    ? { ok: true }
    : { ok: false, code: "NO_PASSWORD", message: "Wrong password" },
```

### Timers
`duration` is milliseconds, or a function of the context. The timer restarts on every entry (including re-entry).
`onTimeout` is required whenever `duration` is set, fires once, and never fires after the phase was left.
The server owns the clock: clients render a countdown from `phaseEndsAt`. The runtime also writes the active phase's duration to `state.phaseDurationMs` (0 when it has no timer) on every entry, so client clocks and progress bars read it instead of mapping phases back to option names.

A real-time phase declares `onTick(ctx, dtMs)`, called every `tickMs` while the phase is active — default 100 ms (10 Hz); it must be an integer >= 1 and is rejected at definition time without `onTick`.
`dtMs` is that nominal interval, not wall-clock elapsed time, so integrating state by it (`pos += speed * dtMs / 1000`) is deterministic: tick k is due at enter + k·tickMs.
Ticks stop as soon as the phase is left — including a transition queued from within `onTick` — and on shutdown; leaving and re-entering restarts the cadence.
Like `onPlayerSync`, ticks are not wrapped by phase middleware.
On a live room the Colyseus clock quantizes delivery to its ~16 ms grid. Ticks are anchored to the phase entry — tick k is scheduled for enter + k·tickMs regardless of when tick k−1 actually fired — so a tick can land up to one grid step late but never more: lateness is not carried into the next tick. An action in that window would otherwise replay with one extra tick, so the log corrects it without logging each tick (which would be too chatty): while a ticking phase is active, every entry records `ticks` — the ticks fired since the phase was entered — and `replayLog` caps that phase's delivery at the recorded count, applying deferred ticks in fire order at the next entry boundary (or discarding them when the phase is left first), exactly as the live room did. Legacy logs without `ticks` replay every nominally due tick, as before. Timeouts have the same skew; the log corrects those too (see the Determinism contract).

Two transport limits bound a real-time phase. The room patches state to clients at 20 Hz (every 50 ms, the Colyseus default); `patchRateMs` on `createGameServer` changes that (10–1000 ms). Client actions are rate-limited per player at 10 per second with a burst of 20 (`rateLimits.action`); to stream one action faster — a tap race at about 12 taps per second, say — declare that action's own `rateLimit` (see Actions) rather than raising the shared budget for every action. The declared ceiling is 100 actions/s with a burst of 200.

A host pause (see Host controls) freezes everything a timer drives: the deadline, the tick cadence and queued actions all stop at the instant in `state.pausedAt`, and resume with no gap because `RESUME_GAME` shifts `phaseEndsAt` by exactly the paused time. Client side, `manager.countdown()` clamps its clock to `pausedAt` while that is non-zero, so a countdown never runs out mid-pause; the urgency feedback keeps observing the server clock through the pause (the offset stays fresh for the resume) but fires nothing until `pausedAt` clears.

### Lobby
Built in. `START_GAME` is host only and needs `minPlayers` active players (else `NOT_ENOUGH_PLAYERS`).
Clients read `state.canStart` instead of recomputing that rule.
Set `autoStart: true` on the definition (default `false`) to also start once every seated player is ready and there are at least `minPlayers`.
Returning to the Lobby activates every waiting (mid-game) joiner.

### Phase middleware
Game-level middleware registered on `defineGame` runs around every phase's `onEnter`, `onTimeout`, `onRosterChange` and
around every action handler (including the built-in lobby actions), and observes transitions. It is Koa-style onion
middleware: the first entry in the array is outermost, each layer calls `next()` to reach the next one, and chains are
synchronous in v1 — `PhaseMiddleware` returns `undefined`, so an `async` layer is a compile error (the runtime still
rejects a thenable return value from untyped callers).

```ts
const log: string[] = [];

export const ButtonGame = defineGame<State, Priv>({
  name: "FirstToPress",
  version: "1",
  // ...phases as in Minimal game
  middleware: [
    (ctx, next) => { log.push(`outer ${ctx.event.kind}`); next(); }, // first registered is outermost
    (ctx, next) => { if (ctx.event.kind === "enter") next(); },      // omitting next() skips the hook
  ],
});
```

Every call receives `ctx`, the usual context plus a `readonly event`:

| `event.kind` | When | Extra fields |
|---|---|---|
| `enter` | around each phase's `onEnter` | — |
| `timeout` | around each phase's `onTimeout` | — |
| `roster-change` | around each phase's `onRosterChange` | — |
| `action` | around each action handler, built-ins included | `actionType`, `senderId`, `payload` (zod-parsed), `textFields?` (the action definition's declared text fields), `filterLevel` (the room's current level, default `"off"`) |
| `transition` | after the source hook's chain unwinds, just before the target's `onEnter` chain runs | `from`, `to` |

Semantics:

1. Hooks and handlers run inside the middleware chain. `next()` invokes the inner layer (the next middleware, or the hook/handler itself); omitting `next()` skips the hook/handler — allowed and documented. Calling `next()` twice for one event throws (`middleware[i] called next() twice for one <kind> event`) instead of double-running the inner layers.
2. Transitions stay queued: `ctx.transition("X")` called inside a hook or middleware still applies only after the outermost hook returns, exactly as without middleware. Middleware cannot apply a transition synchronously.
3. Transition observation is an event (`{ from, to }`), not a wrapped `ctx.transition`. The event fires only after the source chain has fully unwound. It also covers `returnToLobby` (`to: "Lobby"`) and re-entering the current phase (`from === to`).
4. Errors: a middleware throw is handled exactly like a hook throw today — on the action path the sender gets `INTERNAL`; enter/timeout/roster paths follow the existing hook-failure path; a throw on a `transition` event defers the same way and never cancels the transition it observes. No new error codes.
5. Rejecting: middleware gets `ctx.reject(code, message, options?)` for `action` events (it throws for any other event kind) — the sender gets the `ERROR` with that code and message, and the rejection counts in `rejectionCount`. Pass `{ redactPayload: true }` to also count it in `redactedRejectionCount`: an action log then records the entry with `rejected: true`, `redacted: true` and no `payload`, so rejected text (like a filter hit) never lands in the log or a replay bundle. It does not stop the chain by itself: omit `next()` to keep the handler from running. Middleware still cannot cancel a queued transition.
6. `defineGame` validates at definition time: `middleware` must be an array of functions, otherwise the problem is listed in the `GameDefinitionError`. Reserved action names are unchanged.
7. Ordering: for `enter`, the outermost middleware runs first; a transition event fires only after the full chain unwinds (consistent with queued transitions).
8. The built-in lobby hooks run through the same wrapped path — middleware applies to `Lobby` too.

Non-goals in v1: no async/await inside the chain (synchronous; a middleware that returns a Promise throws
`middleware[i] returned a Promise; the middleware chain is synchronous` on the first event — do fire-and-forget work
outside the chain), no cancelling queued transitions.

#### Built-ins
- `loggingMiddleware({ log })` — one line per event, no hardcoded console. Exact formats: `enter <phase>`, `timeout <phase>`, `action <ACTION_TYPE> by <senderId> in <phase>`, `transition <from> -> <to>`. No line for `roster-change`.
- `timingMiddleware()` — records per-phase durations into a store kept outside `ctx.priv` (keyed by it; read back with `getPhaseTimings(priv)`); each phase gets `{ enteredAt: number, durationsMs: number[] }`. Started on enter (before the hook), closed when a transition out of that phase is observed. The currently open phase has no final duration yet. Never touches `ctx.state` (it is synced to clients) or `ctx.priv`; timing metadata stays server-side.
- `actionLogMiddleware()` — append-only, JSON-serializable record of every middleware-visible event, kept outside `ctx.priv` (read back with `getActionLog(priv)`); see Action log and replay below.
- `textFilterMiddleware(filter)` — rejects an action whose declared text fields fail the room's filter level; player and audience actions alike (an audience action declares its `textFields` the same way). Declare which payload fields are free text per action (`textFields: ["..."]` on the action definition; the framework never guesses) and how strict this room is via `filterLevel?: (options) => "off" | "moderate" | "strict"` on the game definition (default `"off"`). For each declared string field it runs `filter.check(value, level)` in declaration order and, on the first failure, rejects with `CONTENT_REJECTED` and a fixed core string (`CoreStrings.contentRejected`, default `CLIENT_MESSAGES.CONTENT_REJECTED`) — always with `redactPayload`, so an action log records the rejection without the offending text — without running the handler. The filter's own reason never reaches a client; it is passed only to `{ onRejected?(ctx, reason) }` (the second argument), which fires after the rejection is recorded; the game can react (e.g. count rejections) but cannot change the outcome. A `TextFilter` comes from `@openparty/content` (`createTextFilter()` is the default English one); at `"off"` the filter is never called, and actions without `textFields` pass untouched.

### Round modules
A round module is a self-contained sub-game: its own phases and actions over a slice of the host's synced state. Define it once with `defineRoundModule`, mount it into a game under a name prefix with `mountRoundModule` (both from `@openparty/core/kits`, `@experimental`) — the mount returns ordinary phase definitions to spread into `GameDefinition.phases`.

```ts
import { defineRoundModule, mountRoundModule, roundModuleActionFactory } from "@openparty/core/kits";
import { z } from "zod";

interface TapSlice { taps: Record<string, number> }
const action = roundModuleActionFactory<TapSlice, {}, { limit: number }>();

export const TapRound = defineRoundModule<TapSlice, {}, { limit: number }, { total: number }>({
  id: "tap",
  enter: (ctx) => { ctx.state.taps = {}; }, // per-run setup; runs on entry into the first declared phase
  phases: {
    Tap: {
      duration: 10_000,
      onTimeout: (ctx) => ctx.finish(),
      actions: {
        TAP: action({
          from: "player",
          payload: z.object({}),
          handler: (ctx) => {
            ctx.state.taps[ctx.playerId] = (ctx.state.taps[ctx.playerId] ?? 0) + 1;
          },
        }),
      },
    },
  },
  result: (ctx) => ({ total: Object.values(ctx.state.taps).reduce((a, b) => a + b, 0) }),
});

export const MyGame = defineGame<State, Priv>({
  // ...name, version, player limits as in Minimal game
  startPhase: "Ready",
  createPrivateState: () => ({ tap: {} }),
  phases: {
    Ready: {}, // the host starts a round by transitioning to the prefixed name, "MOD_Tap"
    ...mountRoundModule(TapRound, {
      prefix: "MOD",
      slice: (state) => state.tap, // the module's slice of the host's synced state
      priv: (priv) => priv.tap, // its slice of the private state
      params: { limit: 5 }, // per-run parameters, read as ctx.params in the module
      onDone: (ctx, result) => { // the host's full context; leave the module from here
        ctx.state.roundTotal = result.total;
        ctx.transition("Scored");
      },
    }),
    Scored: {},
  },
});
```

Naming and validation. The module's phases become `<prefix>_<Phase>` and its actions `<PREFIX>__<ACTION>` (the prefix upper-cased), e.g. `MOD_Tap` / `MOD__TAP`; both are validated at mount time against the same name rules as a game, and a `GameDefinitionError` lists every problem. `defineRoundModule` validates the module's own names: phase names follow the game phase rule (`Lobby` stays reserved), action names are SCREAMING_SNAKE_CASE, and none of them may be a reserved built-in — a prefixed name can never equal one, so the module's own name is what gets checked. `mountRoundModule` validates the mount's own prefixed names. The game-level validation lives in `defineGame`, which sees the whole phases record: duplicate-prefix mounts (the same module twice, or two different modules under one prefix) and a game-declared phase shadowing a mount's phase are rejected there at definition time. The shadowing check sees only the final record, so it catches a game phase written after the mount spread; one written before it is silently overwritten by the mount. The same module can be mounted several times in one game under different prefixes. Before mounting, define the module with `defineRoundModule` — that is what makes every definition-time validation apply; `mountRoundModule` validates only the mount's own prefixed names, so a module skipped past `defineRoundModule` bypasses the local name rules and the reserved-action check entirely.

What a module hook sees. `state` narrowed to its slice, `priv` narrowed to its private slice, and `params` — the type system keeps it away from the rest of the host's state. `transition` takes a module-local phase name; the mount maps it to the prefixed one, so a module moves between its own phases without knowing the prefix. The context also forwards `returnToLobby`, `rng`, `newId` and `now`, plus the usual `players`/`send`/`broadcast`/`showTo`/`hideFrom`/`log`.

Leaving. Two ways, and they do not both produce a result. Through `ctx.finish()` — the intended path — the slice's `result(ctx)` is computed and the mount's `onDone(hostCtx, result)` runs with the host's full context, so the host leaves the module from there (queue a transition or return to the lobby). Through `ctx.returnToLobby()` — a host abandoning the module mid-run — the result is not computed and `onDone` does not run; whatever the module left in the slice stays in the host's state, so the next run can reset it in `enter`. `enter` runs on every entry into the module's first declared phase — not just on module entry — before that phase's `onEnter`: a module that transitions back to its first phase re-runs `enter`, which resets the slice and loses any mid-run state it kept there. Reset per-run state in `enter`, never in closures: `replayLog` re-runs the same definition object, so a closure flag would break replay determinism. A module session replays like any other — the log records the prefixed names and `replayLog` re-drives the mounted phases through the same definition.

Screens and bots. The client sees a mounted module's phases under their prefixed names (`<prefix>_<Phase>`), so its screen table must be re-keyed the same way. `prefixedScreens(screens, prefix)` from `@openparty/game-ui` (`@experimental`) re-keys a module-local `{ [Phase]: screen }` table into entries ready to spread into the game's table:

```ts
import { prefixedScreens } from "@openparty/game-ui";

const MOD_SCREENS = { Tap: { component: TapScreen, waitingLabel: "Tapping", banner: "" } };

export const PHASE_SCREENS = {
  [LOBBY_PHASE]: { component: WaitingRoom, waitingLabel: "Waiting", banner: "" },
  ...prefixedScreens(MOD_SCREENS, "MOD"), // key: MOD_Tap
} satisfies Record<KnownPhase, PhaseScreen>;
```

The result carries exactly the prefixed literal keys (no string index), so a module phase left out of `MOD_SCREENS` is still missing from the game's table and its `satisfies` check fails at compile time. For bots, `composeStrategies(base, { [prefix]: strategy })` from `@openparty/bots` (`@experimental`, see Bots) returns one strategy: the matching module's `play` runs in a `<prefix>_<Phase>` phase (longest prefix wins), the base `play` elsewhere, and both `host` hooks (base first) where present.

### Turn order and teams

Phases that need a reproducible seating sequence or fixed partitions can use four pure helpers from `@openparty/core/kits` (`@experimental`). They work on player ids, never mutate their inputs, and take the same seeded `rng` source as the rest of the runtime so a recorded session replays identically.

```ts
import { assignTeams, createTurnOrder, nextTurn, teamTotals } from "@openparty/core/kits";

const order = createTurnOrder(ids, ctx.rng); // a fresh, shuffled array
const present = new Set(activeIds);
const nextId = nextTurn(order, currentId, present); // undefined when nobody is present
const teams = assignTeams(order, [1, 3], ctx.rng, soloHistory); // [[one id], [three ids]]
const totals = teamTotals(scores, teams); // one sum per team, in order
```

`createTurnOrder(ids, rng)` shuffles a copy of `ids`. `nextTurn(order, current, presentIds)` walks forward from `current`, wrapping at the end (and starting at the first id when `current` is not in the order), then returns the first id in `presentIds` — or `undefined` when none of the order is present; if only `current` is present, it keeps the turn.

`assignTeams(ids, shape, rng, history?)` partitions the ids into teams of the requested sizes. Sizes must be positive integers summing to the id count; otherwise it throws a plain `Error` — a caller bug, never a client-visible message. When a shape has single-seat teams those seats rotate: pass the ids that held them in earlier rounds as `history` (oldest first — just append the sole member of each assignment), and ids never used there come first, then the least recently used ones. `teamTotals(scores, teams)` sums a `Record<string, number>` keyed by playerId, counts an id with no score as zero, and returns one number per team.

### Graph helpers

A track or board can be described as a directed graph and queried with three pure helpers from `@openparty/core/kits` (`@experimental`). A `Graph` is a plain record from a node id to the ids it leads to; an id with no entry is not a node. The helpers never mutate their input and use node, edge and start vocabulary only.

```ts
import { type Graph, reachable, shortestPath, validateGraph } from "@openparty/core/kits";

const track: Graph = {
  start: ["left", "right"],
  left: ["finish"],
  right: ["finish"],
  finish: [],
};

reachable(track, "start", 2); // { ends: ["finish"], branches: ["start"] }
shortestPath(track, "start", "finish"); // ["start", "left", "finish"]
validateGraph(track, ["start"]); // []
```

`reachable(graph, from, steps)` follows up to `steps` edges and returns `{ ends, branches }`: every node a walk can end on — reached at `steps` edges, or with no outgoing edges — and every branch point a walk passes through (a node with more than one outgoing edge), each listed once. Each node is walked once per depth, so a node reached at two depths is walked twice, and a walk that only leads back into a cycle keeps going until `steps` is reached — its end is the node the `steps`-th edge lands on. `steps` of 0 returns `from` itself. An unknown `from` is a caller bug and throws a plain `Error` — validate the content once at load.

`shortestPath(graph, from, to)` returns the fewest-edge route as a node list (both ends included), or `undefined` when `to` cannot be reached. `validateGraph(graph, starts)` reports all problems in one list: an edge whose target is not a node, an empty starts list, each start that is not a node, and each node no start can reach (checked only when at least one start is a node). It returns an empty array for a valid graph. One or more starts are valid — several model a board with multiple spawn points; an empty list is not. The content schema stays in the game; `packages/content/README.md` shows a graph file loaded with `loadJsoncDir`.

### Action log and replay
`actionLogMiddleware()` records everything the middleware sees into an append-only, JSON-serializable log
kept alongside `ctx.priv` — a server-side record of the whole room session. Register it like any other
middleware; unregistered games pay nothing (the chain early-returns on an empty array).
Register exactly one instance per game: a second instance recording for the same priv throws
`DuplicateActionLogMiddlewareError` instead of silently double-recording every event (colliding `seq`s,
broken replay).

```ts
import { actionLogMiddleware, getActionLog } from "@openparty/core";

export const ButtonGame = defineGame<State, Priv>({
  // ...phases as in Minimal game
  middleware: [actionLogMiddleware()],
});
```

The log is created lazily on the first event and kept in a module-level store keyed by the private-state
object (the same pattern as `timingMiddleware`, read back with `getPhaseTimings(priv)`), so framework data
never collides with a game's own private fields and a frozen or sealed private state works unchanged. It
never touches `ctx.state`; export it with `JSON.stringify(getActionLog(priv))`. Because the store is keyed
by the object, `createPrivateState()` must return a fresh object on every call: the `GameRuntime` constructor throws
`InvalidPrivateStateError` for a primitive or `null`, but a shared object (`() => SHARED`) is not detected and makes
every room and replay table append to one log and one timing store.

**Header** — written on the first entry:

| Field | Meaning |
|---|---|
| `seed` | Room RNG `Seed`, four unsigned 32-bit numbers (see Determinism contract) |
| `game` | Definition name; `replayLog` refuses a log recorded for another game |
| `version` | Definition version; `replayLog` refuses a log recorded for another version, or one without it (recorded before versioning) |
| `protocolVersion` | The framework's `PROTOCOL_VERSION` at record time; `replayLog` refuses a log recorded under another one, or one without it (recorded before protocol versioning) |
| `startedAt` | `ctx.now()` at the first entry (the construction-time Lobby enter) |

**Entries** — one per middleware-visible event, in append order:

| Field | Meaning |
|---|---|
| `seq` | 1-based, strictly increasing |
| `t` | `ctx.now()` at record time |
| `phase` | Current phase; for `enter`, the phase being entered |
| `kind` | `"action" \| "transition" \| "enter" \| "timeout" \| "roster-change"` |
| `actionType`, `senderId`, `payload` | `kind === "action"` only; `payload` is the zod-parsed action object |
| `rejected` | `kind === "action"` only; `true` when the handler called `ctx.reject()` or threw a `FrameworkError` (the action ran but changed nothing). Absent on accepted actions |
| `redacted` | `kind === "action"` only; `true` when the rejection asked for payload redaction (`ctx.reject` with `redactPayload: true`) — the entry then carries no `payload`. The action was refused before the handler ran, so it changed no state and `replayLog` skips re-dispatching it. Implies `rejected: true` |
| `from`, `to` | `kind === "transition"` only |
| `ticks` | While a ticking phase (`onTick`) is active, on every entry kind: the ticks fired since the phase was entered (0 on its own `enter`). Absent otherwise; logs without it replay every nominally due tick |

Actions rejected **before the handler chain** — malformed envelope, unknown action, unauthorized sender,
inactive player, invalid payload — are **not** logged: they never reach the middleware and change no state.
An action whose *handler* calls `ctx.reject()` or throws a `FrameworkError` (as the built-in `START_GAME` does with too few players) has reached the chain and **is** logged, marked
`rejected: true`; it changes no state either, and such logs replay — the re-dispatch re-runs the handler
(RNG draws included) and must reject again (a mismatch in either direction throws). A rejection recorded with
`redactPayload: true` — a middleware that refused the action before the handler ran (the text filter does this) — is logged with `rejected: true`,
`redacted: true` and no `payload`; because it changed no state and drew no RNG, `replayLog` skips re-dispatching it
(the clock still advances to its `t`). For such refusals to be logged at all, register the logger outside the
refusing middleware (`middleware: [actionLogMiddleware(), textFilterMiddleware(filter)]`) — a layer that omits
`next()` never runs what is inside. Roster changes are recorded for observability (see the replay limitation below).

**Roster.** When `START_GAME` is dispatched, the middleware also records `log.roster` — the seats in
seat order at start time, each as `{ id, isConnected, isReady, isActive }`, captured once (a second
start after `returnToLobby` does not overwrite it). Lobby-only sessions have no roster. This is what
makes logs from real rooms replayable: replay pre-seats exactly these seats — restoring the recorded
flags, so the bench-on-start and every `activePlayers()` read match live — and maps their ids
positionally to `p1..pN`, so every recorded sender re-dispatches against the matching replay seat
(the live host is always the first seat, and the replay table's first seat is its host).

**Determinism contract.** A log replays exactly when its three non-determinism sources are controlled:

- **RNG.** Rooms draw their randomness from `sfc32`, a PRNG with 128 bits of state; each room gets a
  `Seed` (four unsigned 32-bit numbers) from `crypto.getRandomValues` at creation, recorded in the header,
  so published ids do not reveal the stream. `ReplayHost`, `FakeHost`/`TestTable` accept a `Seed` or a
  number (expanded by `seedFromNumber`); an unseeded host is `seedFromNumber(0)`, so even unseeded test
  rooms are replayable by seed (and their ids from `ctx.newId()` stay unique).
- **Daily content.** A mode in which every room on the same day deals the same orderings draws from
  `dailyRng(day, salt)` instead of the room RNG: the FNV-1a hash of `${day}:${salt}` seeds `mulberry32`,
  so all servers (and replays) draw the identical sequence per day and salt, without consuming the room's
  stream. `utcDay(ctx.now())` yields the UTC date as `YYYY-MM-DD`; record it in `ctx.priv` once per game
  and use a distinct salt per use (e.g. one for orderings, the round number for dealing).
- **Clock.** Replay scripts the fake clock: it advances to each entry's `t` before applying the entry, and
  logged timeouts are authoritative — when replay enters a timed phase, its timer is made to expire at the
  time recorded in the log. A live room's phase timers run on Colyseus's tick-quantized clock (a ~17 ms
  grid), so a timeout can fire a few ms early or late relative to enter + duration; `phaseEndsAt` in
  replayed snapshots is the logged timeout time, not enter + duration. Recorded tick counts are
  authoritative the same way: while a ticking phase is active, each entry's `ticks` caps how many of that
  phase's ticks the replay fires before it — a live host delivers them up to one grid step late — so an
  action that landed in the late-tick window replays with exactly the live tick count. The cap applies
  deferred ticks through `GameRuntime.runStep`, which runs them as one full step so any transition they
  queue drains before the next entry.
- **IDs.** Identifiers that land in synced state or an action payload must come from `ctx.newId()` (drawn
  from the room RNG). `crypto.randomUUID()` breaks replay: re-dispatched payloads reference ids the fresh
  runtime never generated.

**Replay.** `replayLog(definition, log, init)` (from `@openparty/core/replay`; `@openparty/core/testing`
re-exports it for existing test suites) re-drives a fresh runtime on a `ReplayHost` — same definition, RNG
seeded from the header, clock starting at `header.startedAt`, the recorded roster pre-seated with its flags
restored (`p1..pN` mapped positionally; a log without a roster — a lobby-only session — needs `init.players`
instead, which pre-seats that many seats) — dispatching every logged action in order:

```ts
import { replayLog } from "@openparty/core/replay";

const { states } = replayLog(ButtonGame, log, {
  state: new State(), // same shape as passed to TestTable
  options: {},
  // players is only needed for logs without a recorded roster (lobby-only sessions)
  // seed defaults to log.header.seed
});
```

`states[0]` is the fresh construction at `header.startedAt`, before any entry; each following element is
one deep-cloned snapshot per step — every logged `action`, `timeout` or lobby `roster-change` starts a step
(the roster change re-runs the lobby hook only when it auto-started the session, so the replay performs the
same start at the same time; any other one advances the clock and nothing else), and the transitions and
enters that follow from it belong to the same step. It throws when
the log's shape is malformed — validated up front against `ActionLogSchema` with named errors: `entries`
not an array, an entry that is not an object or lacks a known `kind`, numeric `t` and `seq` and a string
`phase`, `header` missing or lacking a string `game`, a four-number `seed` and number `startedAt`, a roster
entry missing its `id`/flags, or any unknown field anywhere in the log (the schema is strict) — when the
first entry is not the construction-time Lobby enter (every recorded session starts with it), when the log's `game` does not match the definition, when its `version` differs from the
definition's or is absent (a log predating versioning), on a mid-game roster change, on out-of-order
entry times,
when a re-dispatch rejects an action the log records as accepted or accepts one recorded with
`rejected: true` (a mismatch in either direction means the log is not what this definition produces), or
when a logged transition or enter contradicts what the replayed runtime actually did — each step asserts
its own consequence run, so a tampered log throws naming the mismatch.

`ActionLogSchema` (from `@openparty/core`) is the zod schema behind that validation: strict objects over
the exact log shape, with `ACTION_LOG_ENTRY_KINDS` as the single list of entry kinds behind the schema's
`kind` enum and the replay walk. It is also the gate for untrusted logs — replay bundles and spectators (#19)
parse with it before anything else runs. `ReplayHost` (from `@openparty/core/replay`) is the host `replayLog`
drives: a minimal `RuntimeHost` with a manual clock (`advance(ms)`), seats and the given seed, and no
recording or assertion helpers — client traffic is dropped. Build one directly to drive a `GameRuntime`
over a log yourself.

**Input limits.** A log may come from anywhere, so validation bounds it before anything runs: `t` and
`header.startedAt` are non-negative safe integers, `seq` a safe integer from 1 (an out-of-range value is
rejected naming its allowed range), `entries` holds at most `MAX_ACTION_LOG_ENTRIES` (100,000) entries —
more throws a named error, and an empty log throws "the log has no entries" — and an action entry's
`payload`, when present, must be a plain object (redacted entries carry none and stay valid). Timer
firing is budgeted the same way: one `advance` fires at most `MAX_TIMER_FIRES_PER_ADVANCE` (10,000)
timers and a whole `replayLog` run at most `MAX_TIMER_FIRES_PER_REPLAY` (1,000,000); a log whose time
gaps would fire more throws a named error instead of doing unbounded work (`FakeHost.advance` enforces
the per-advance budget for tests).

**Bundles.** A `ReplayBundle` (from `@openparty/core/replay`) is what a finished session is shared as: the
action log plus `name`, `frameworkVersion`, `gameVersion` and a game-supplied `contentHash`, and
`snapshots` — one synced-state snapshot per phase transition, for viewing without re-running the runtime.
The room records each snapshot as it transitions: the runtime calls `RuntimeHost.notifyTransition(from, to)`
after the transition's middleware event, and the server serializes the state with `syncedJsonOf` (from
`@openparty/shared/schema`) — plain JSON of the synced state with `.view()` fields dropped at every level, so
a snapshot never carries `ctx.priv` or per-client data. Each snapshot names the `seq` of the log's
`transition` entry it belongs to and shows that transition's `from` phase — the final state of the phase
being left. Recording is tied to the log: a room keeps snapshots only while the game registered
`actionLogMiddleware` (a bundle needs both halves, so a log-less game records nothing), and at most
`maxReplayTransitions` of them (`GameServerOptions.maxReplayTransitions`, default 5,000 — no normal party
reaches it); once the log outgrows the bound the export answers the fixed `NOT_ALLOWED` refusal instead of
shipping a truncated bundle.

The host exports with `room.request(ClientMessage.EXPORT_REPLAY)` — on a game client, `manager.exportReplay()`
from `@openparty/game-client`, which normalizes the answer the same way `sendAction` does (a well-formed
refusal is passed through and remembered in `lastServerError`; a malformed reply — including a bundle-shaped
reply without a number `bundleVersion` or an array `snapshots` — or a failed request becomes a fixed
`BAD_REPLY`/`CONNECTION_LOST` result). The raw answer is an `ExportReplayResponse` (from
`@openparty/shared`) — the bundle, or a refusal shaped like a rejected `ActionResult`: `UNAUTHORIZED`
for a non-host (including spectators), `NOT_ALLOWED` when the game records no action log or its logged
transitions do not match the recorded snapshots (a middleware that drops transition events makes export
impossible), and `INTERNAL` if building the bundle throws. The bundle's `frameworkVersion` is
`FRAMEWORK_VERSION` from `@openparty/shared`; `contentHash` comes from an optional
`definition.contentHash()` — a synchronous hash of what the game plays from (WitClash hashes its category
files), defaulting to `""`.

`createBundle(parts)` stamps the current format version. `parseBundle(json)` validates untrusted bundle
JSON against `ReplayBundleSchema` (strict objects, snapshot state as JSON) and throws a named error on an
unknown `bundleVersion` — the common "written by a newer framework" case. `hashBundle(bundle)` is the
sha-256 hex digest of the bundle's canonical JSON (object keys sorted; arrays keep their order), computed
with Web Crypto so it runs in browsers, and stable across key order. `verifyBundle(bundle)` checks
consistency without a runtime — the log header must match the bundle's `name`/`gameVersion`, and snapshot
`seq`s must be strictly increasing with each naming a `transition`/`enter` entry in the log — returning
`{ ok: true }` or `{ ok: false, seq, phase, reason }` for the first failure (non-snapshot failures report
`seq: 0`).

**Viewing.** A bundle is meant to be watched without re-running the runtime: `ReplayViewModel` (from
`@openparty/game-ui`) takes the bundle file's text, validates it structurally (a wrong `bundleVersion`,
missing or malformed snapshots set its `error` and leave no snapshots) and steps through the `snapshots` —
`index`, `current` (the snapshot's synced state as plain JSON) and `phase` are reactive, `next()`/
`previous()`/`goTo(i)` clamp at the ends, and `play()` auto-advances on an injectable timer.
`snapshotManager(viewModel, stateClass)` adapts it to the shape screens read from a `GameConnectionManager`:
`state` is a fresh `stateClass` instance filled from the current snapshot (via `syncedStateFromJson`, the
inverse of `syncedJsonOf`, from `@openparty/shared/schema`), and `isSpectator` is always true — so a game's
existing screens render a replay read-only. Snapshots hold synced state only: no private or per-client data,
and player ids are the live ones (no `p1..pN` remapping). `replayManager(viewModel, stateClass)` extends the
snapshot manager with the other members screens read while mounting in replay mode — `me()` is empty,
`leave()` is a no-op and `countdown()` is rebuilt from the snapshot's own clock fields; a screen may read only
those, and where a screen demands the game's manager type the adapter is cast at the use site. The framework
ships the viewer itself: `ReplayViewer` (from `@openparty/game-ui/components`) takes the game's
`PHASE_SCREENS`-shaped table, its synced state class and a title; `mountReplayIfRequested(ReplayViewer,
target, props)` mounts it only when the URL carries a `?replay` parameter (WitClash wires exactly this in its
entry point — see its README); and `ExportReplayButton`/`downloadReplay` give the host an "Export replay"
button that downloads the bundle as `<name>-replay.json`.

**Limitations in v1.** Mid-game roster changes are not replayed: `replayLog` throws naming the first such
entry. Lobby-phase roster changes are skipped — the table is already seated — except the one that
auto-started the session, which re-runs so the replay performs the same start at the same time; a game whose
`Lobby.onRosterChange` writes synced state may diverge in intermediate states for sessions with other lobby
joins/leaves (final states still match). A sender that is not in the recorded roster (for example a joiner of
a second session after `returnToLobby`) makes the re-dispatch throw. Synced state that stores seat ids (for
example a winner) holds the replay seats' `p1..pN` ids, not the live ones — the same seats positionally. A log that contains a failed run
(a hook threw and the failure policy returned the room to the Lobby: a transition to the Lobby with no
`returnToLobby` behind it) is not replayable: the re-dispatch fails the same way, and `replayLog` throws
`replayLog: entry N re-ran into a failed run (...)`. No log cap; party sessions
are minutes long.

**Compatibility.** Replay re-runs the definition's handlers and hooks against the recorded events, so a log
is guaranteed to replay only against the definition that recorded it. Some staleness `replayLog` detects
outright with a named error (shape, game/version mismatch, ordering, phase and accept/reject divergence);
other changes replay "successfully" into different state values — the walk asserts phases and action
outcomes, never state contents.

| Change | Breaks replay? | Why |
|---|---|---|
| Handler or hook logic change | Yes | Handlers and hooks re-run; changed logic writes different state (and may draw a different number of RNG values — see below) |
| Added or removed `ctx.rng()` draw | Yes | The seeded stream is positional: one extra or missing draw shifts every later draw, including `newId` ids, for the rest of the replay |
| Changed phase `duration` | Yes, when the new deadline falls before a logged event | Logged timeouts stay authoritative (they keep their recorded times), but a replayed timer that beats the log produces a timeout the log does not have — the per-step phase assertion throws |
| Changed option schema defaults | Yes, unless the same options are passed to `replayLog` | The log records no options; the replayed runtime sees `init.options`, so a changed default re-runs handlers with different inputs |
| Renamed action or phase | Yes | The log stores names as strings: a renamed action fails its re-dispatch, and a renamed phase contradicts the logged transitions/enters — both throw |
| New unrelated phase | No | Replay only walks recorded events; a phase that never appears in the log is never entered |
| Changed UI only | No | The client renders synced state and sends actions; it contributes no logic to the server-side replay |
| Framework upgrade that changes `GameRuntime` ordering | Yes | Replay runs on the current framework's runtime (transition queue, middleware chain, built-in lobby behavior); if the order of effects changed since recording, the log's consequences no longer match — the step assertions throw, or state diverges |

**What is recorded to detect it.** `header.game` (the definition name) and `header.version` (a free-form
string the game author bumps; compared by exact equality). `header.protocolVersion` (the framework's
`PROTOCOL_VERSION`, bumped with breaking wire or log-format changes — see Protocol versioning) is compared
by exact equality too: a log recorded under another protocol, or without one, is refused outright. The
header seed is recorded as well, but to reseed the runtime, not to compare.

**Old logs.** A mismatch surfaces as a named `replayLog:` error — or, for changes that only alter state
values, as a replay that completes with different states. No migration exists: a log without
`header.version` (recorded before versioning) or `header.protocolVersion` (recorded before protocol
versioning) is refused outright. The recommended practice is to keep the
game at the recorded name and version to replay its log — bump `version` whenever you change anything the
table above marks "yes".

**Runtime additions.** Action middleware events carry the zod-parsed `payload`; every context exposes
`ctx.gameName` (definition name), `ctx.gameVersion` (definition version, recorded in the log header),
`ctx.seed` (room RNG seed, recorded in the log header) and `ctx.newId()` (deterministic ids — see the
Determinism contract above). Middleware contexts also expose `ctx.rejectionCount`, the live count of rejections
(`ctx.reject()` calls and a handler-thrown `FrameworkError`) for the current dispatch, so a middleware can tell
after `next()` whether an action's handler rejected.

### Awards
`@openparty/core/awards` lets a game declare awards as data — pure reducers over the session's action log —
and compute them when the session ends:

```ts
import { getActionLog } from "@openparty/core";
import { computeAwards, type AwardDefinition } from "@openparty/core/awards";

const fastestAnswer: AwardDefinition = {
  id: "fastest-answer",
  title: "Fastest answer",
  higherIsBetter: false, // the smallest delta wins
  reduce(entries) {
    const scores = new Map<string, number>();
    let windowStart: number | undefined;
    let answered = new Set<string>();
    for (const entry of entries) {
      if (entry.kind === "enter") {
        windowStart = entry.t; // a new phase opens a new answer window
        answered = new Set();
        continue;
      }
      if (entry.kind !== "action" || entry.actionType !== "SUBMIT" || entry.senderId === undefined) continue;
      if (windowStart !== undefined && !answered.has(entry.senderId)) {
        scores.set(entry.senderId, entry.t - windowStart); // first answer in the window only
        answered.add(entry.senderId);
      }
    }
    return scores;
  },
};

// Wherever the session ends (e.g. the Results phase):
const log = getActionLog(ctx.priv);
if (log) for (const award of computeAwards(log, [fastestAnswer])) { /* award.winners, award.scores */ }
```

- `AwardDefinition` is `{ id, title, reduce(entries, roster), higherIsBetter? }` (default `true`). `reduce`
  receives the log's entries — rejected ones (`rejected: true`) are filtered out before any reducer runs,
  because they changed nothing and score nothing — plus the recorded roster (an empty array when the session
  never started), and returns a `Map<playerId, number>`. Entries and their payloads are read-only.
- `computeAwards(log, defs)` returns one `AwardResult` per declaration, in order: `{ id, title, scores,
  winners }`. `winners` carries the best score(s) — ties share, in the score map's iteration order — and is
  empty when the reducer returned no data.
- An award that needs game state at each step (anything not a fact about the log) uses the escape hatch: the
  game feeds accumulators into its private state as play progresses, then declares the award with a reducer
  that ignores the log — a closure over the final private data, e.g. `reduce: () => new Map(
  Object.entries(ctx.priv.fastestTimes))`. There is no framework code for this; it is the game's own
  bookkeeping.

### Protocol versioning
`PROTOCOL_VERSION` (from `@openparty/shared`) is an integer identifying the wire and action-log protocol.
Every first-party client — the browser SDK (`GameConnectionManager`), bots (`joinBots`, `BotTable`,
`DemoTable`), the terminal client (`GameClient`) and the test helpers (`TestServer.createRoom`/`join`/`joinAs`)
— sends it as `protocolVersion` in its create/join options. Both option schemas accept an optional integer
`protocolVersion`. The server enforces it on every create and join, before any seating work: a missing or
different version is refused with close code 4426 (`CLOSE_CODES.VERSION_MISMATCH`) and the message
`Protocol version mismatch: client {client}, server {server}` filled from numbers only — a missing client
version renders as `unknown`. The browser SDK shows that filled text in `lastServerError`; token reconnects
are not re-checked, since they carry no options. Bump the constant whenever you change anything breaking on
the wire or in the log format: every first-party client then sends the new number from one place, and a
mismatch is a close, not a negotiation.

### Errors at definition time
`defineGame` throws `GameDefinitionError` listing every problem: empty `name` or `version`, reserved or unknown
phase names, missing `startPhase`, `duration` without `onTimeout` or a numeric `duration` that is not a finite number > 0, `tickMs` without `onTick` or a non-integer `tickMs` below 1, bad player limits (non-integer, below 1, or `maxPlayers` < `minPlayers`), bad action names.
A `ctx.transition()` to an undeclared phase throws at the call site.

### Errors at runtime
A throwing `onEnter`, `onTimeout`, `onRosterChange`, action handler, middleware or timer callback cannot wedge the room.
The runtime collects every failure of one run and hands them to `definition.onError(ctx, error)` — the single error when
one failed, an `AggregateError` in original order when several did. A throwing `onError` is caught; its failure joins the
rethrow below instead of recursing into `onError` again.
By default (no `onError`, or one that queues no transition) the runtime applies a fixed policy: it sets `state.notice` to
a short fixed message and returns the room to the Lobby — notice only when already there — so the host can start again.
That return is an ordinary transition to middleware (one `transition` event, so the action log and `timingMiddleware`
see it), and `START_GAME` clears `state.notice` when the next game starts.
If `onError` queues its own way out with `ctx.transition()` or `ctx.returnToLobby()`, that runs instead of the default policy.
The run still rethrows what it reported, so the server logs the failure and a failed action answers `INTERNAL`;
a throwing hook never leaves the room mid-phase.
That covers a phase loop (more than 100 chained transitions, including one queued by `onError`), a throwing
`onReturnToLobby` (it runs once, not again by the policy), and a failure while the room is constructed: the initial
Lobby enter is reported to `onError` at construction and does not throw out of it, so the next action is not charged for it.
A `FrameworkError` is exempt only inside an action (below); from `onRosterChange`, `onPlayerSync` or `onTimeout` it is
an ordinary hook failure.

### Error model
Client-visible error strings are fixed and table-driven; raw Zod or exception text never reaches a client.

- Internally, core and server throw `FrameworkError(code, message)` from `@openparty/shared`. Its `message` is for
  server logs and the action log only — clients never see it.
- A `FrameworkError` thrown anywhere in a dispatch (a pipeline check or an action handler) is mapped to
  `{ code, CLIENT_MESSAGES[code] }` for both the pushed `ERROR` and the action's answer, and the room stays in its
  phase: no failure policy, no return to the Lobby. A non-`FrameworkError` throw still goes through the failure
  policy above and answers `INTERNAL`.
- Join/create refusals close the connection with a `CLOSE_CODES` number; the client sees the entry's fixed message:

  | Close code | Name | `ErrorCode` | Client message |
  |---|---|---|---|
  | 4400 | `INVALID_OPTIONS` | `INVALID_ACTION` | Invalid room options |
  | 4401 | `ROOM_FULL` | `NOT_ALLOWED` | Room is full |
  | 4402 | `SEAT_REMOVED` | `KICKED` | Your seat was removed |
  | 4403 | `KICKED_REJOIN` | `KICKED` | Removed by the host |
  | 4403 | `JOIN_REFUSED` | `NOT_ALLOWED` | the game's refusal message (shares 4403) |
  | 4404 | `WATCH_ONLY` | `NOT_ALLOWED` | This room is watch-only |
  | 4405 | `CONTENT_REJECTED` | `CONTENT_REJECTED` | That text was not allowed |
  | 4406 | `SEAT_TAKEN` | `UNAUTHORIZED` | Seat is taken |
  | 4409 | `SEAT_TAKEN_OVER` | `KICKED` | Your seat was opened on another device |
  | 4426 | `VERSION_MISMATCH` | `NOT_ALLOWED` | filled by the server with both protocol versions (a template, not a fixed message) |
  | 4429 | `SERVER_FULL` | `NOT_ALLOWED` | Server is full |
  | 4500 | `INTERNAL` | `INTERNAL` | The server could not handle the request |

- Invalid create or join options are `safeParse`d and refused with the close code above, so a bad option never
  surfaces Zod text; the issues are logged server-side with `logger.warn`. An unexpected throw while creating a room
  or joining one (a failing room code service, state constructor or other bug) is logged with `logger.error` and
  closes with `4500`, never with the exception text. Hook failures reach clients only as `INTERNAL` plus the fixed failure notice.
- `ctx.reject(code, message)` is the one game-authored exception: your message is passed through to the client.
  Keep it short and player-facing; the code still comes from `ErrorCode`.
- The client keeps one `lastServerError` (`GameConnectionManager.lastServerError`): server `ERROR` payloads,
  failed action answers, refused joins (looked up by close code; a `VERSION_MISMATCH` template and a 4403 `canJoin` refusal keep the server-filled text), a failed `join`/`create` (`ROOM_NOT_FOUND`, `BAD_REPLY` or `CONNECTION_LOST`; the exception goes to the `logger` option and the promise still rejects) and a fixed `NOT_CONNECTED`, `CONNECTION_LOST` or `BAD_REPLY` message for local action failures (the exception goes to the manager's `logger` option, default `console.warn`).
  The welcome screen moves a failed join's message into its own error line and clears the toast, so exactly one renders.
  `ServerError.action` is set only by `ctx.reject` and invalid-payload rejections; framework rejections omit it.
  Clear it with `dismissError()`.

`CLIENT_MESSAGES` holds the fixed string per `ErrorCode`; `closeCodeEntry(code)` looks up a close-code entry by
number. Both live in `packages/shared/src/errors.ts`, the single source for the table above.

### Localisation

The protocol does not change: errors keep their `ErrorCode` and English `message`, and the text is decided on the client. `GameConnectionManager` takes an optional `strings` table (`Partial<ClientStrings>`, defaults in `defaultClientStrings`, both from `@openparty/game-client`) that replaces every client-owned message — the room-code validation text, the client-side codes `NOT_CONNECTED`, `INVALID_ACTION`, `BAD_REPLY`, `CONNECTION_LOST`, `ROOM_NOT_FOUND`, and the two state-sync rejection messages (`syncDisconnected`, `syncTimedOut`). In addition, `strings.errors[code]` overrides the text of any code that lands in `lastServerError`; the server's own `message` is used only as a fallback when the table has no entry for the code.

The generic `@openparty/game-ui` components read their labels from one more table, `defaultUiStrings`, set with `setStrings(partial)` at the app root (GameControls menu and dialog, LobbySettings summary, NameInput, Podium, QrCode, the SoundToggle label, the StatusPanel and ProgressStrip done mark, the ProgressStrip typing label, the ChoiceBoard stamp, switch hint, own-item chip and its screen-reader text, the DraftBox counter through its `charsLeft(n)` function entry, the `PhaseClock` announcement through its `secondsRemaining(n)` function entry, and the HowToPlay sheet (heading, close, back/next, and the step dots through its `stepLabel(current, total)` function entry). The table carries a `clientStrings` field: pass the same object to both the manager's `strings` option and `setStrings`, and one table localises both layers. Server error text resolves as `clientStrings.errors[code] ?? message`, so codes you do not translate keep the server's own message.

On the server side, every message the core runtime owns (the lobby built-ins' refusals, the failure notice in `state.notice`, the stopped-runtime error, the text-filter rejection, and the dispatch pipeline's refusal log messages) comes from `defaultCoreStrings` (`@openparty/core`). Pass a partial table as the definition's `strings` field — it lives on the game definition, so replays and tests see it; `defineGame` fills in the defaults:

```ts
const game = defineGame<ButtonState, Priv>({
  // ...
  strings: { cannotKickSelf: "Du kannst dich nicht selbst rausschmeißen", needAtLeast: (n) => `Noch ${n - 1} Spieler fehlen` },
});
```

Function entries receive their arguments (`needAtLeast(minPlayers)`, `notAllowedToSend(action)`). The client-visible entries reach players in `ERROR` payloads or `state.notice`; the log-only ones are `FrameworkError` messages, where clients see the fixed `CLIENT_MESSAGES` text for the code. Your own game-authored `ctx.reject` text is not part of this table.

### Logging

The runtime logs through an injected `Logger` (`@openparty/core`): `info`, `warn` and `error`, each taking an event name and optional fields. Phase code and middleware log through the context — `ctx.log("custom.event", { n: 1 })`. A host that provides no logger gets a no-op, so games run and replay without one; tests assert on `FakeHost.logs`. The logger is injected per host, never process-global.

Log lines are structured: `{ ts, level, event, roomId, ...fields }`, where field values are strings, numbers or booleans only. The `ts`, `level`, `event` and `roomId` keys are reserved — same-named fields from game code cannot overwrite them. Lines carry event names and `playerId` — no player names, no action payloads, no free text. The server's default is `jsonLineLogger` (`@openparty/server`) — one JSON object per line on stdout, no dependency; pass any other `Logger` through `GameServerOptions.logger` to route lines elsewhere (for example pino). Under test, `bootTestServer` is silent by default and takes a capturing logger through the same option. The room lifecycle events the server emits:

| Event | When | Extra fields |
|---|---|---|
| `room.created` | A room is created | — |
| `player.joined` | A player joins the room | `playerId` |
| `player.reconnected` | A disconnected seat reconnects | `playerId` |
| `player.left` | A player leaves or is kicked | `playerId` |
| `action.rejected` | The runtime rejects an action, or a dispatch throws (`code: INTERNAL`) | `code`, `action` (the action's type) |
| `room.disposed` | A room is disposed | — |

## Minimal game: first to press the button

```ts
import { actionFactory, defineGame, EmptyPayloadSchema } from "@openparty/core";

interface State { phase: string; phaseEndsAt: number; canStart: boolean; winner: string }
interface Priv { presses: string[] }

const action = actionFactory<State, Priv, Record<string, unknown>>();

export const ButtonGame = defineGame<State, Priv>({
  name: "FirstToPress",
  version: "1",
  minPlayers: 2,
  maxPlayers: 8,
  startPhase: "Round",
  createPrivateState: () => ({ presses: [] }),
  phases: {
    Round: {
      duration: 10_000,
      onEnter: (ctx) => { ctx.activateWaitingPlayers(); ctx.priv.presses = []; ctx.state.winner = ""; },
      onTimeout: (ctx) => ctx.transition("Done"),
      actions: {
        PRESS: action({
          from: "player",
          payload: EmptyPayloadSchema,
          handler: (ctx) => {
            ctx.priv.presses.push(ctx.playerId);
            ctx.state.winner = ctx.priv.presses[0] ?? "";
            ctx.transition("Done");
          },
        }),
      },
    },
    Done: {
      duration: 3_000,
      onTimeout: (ctx) => ctx.returnToLobby(),
    },
  },
});
```

## Running it

Core is pure; a host drives it:

```ts
const runtime = new GameRuntime({ definition: ButtonGame, state, options: {}, host });
runtime.dispatch(playerId, rawAction);   // client ACTION message; returns the first ServerError rejection, if any
runtime.rosterChanged();                 // after any seat/connection/ready change
runtime.syncPlayer(playerId);            // after a (re)connect
runtime.stop();                          // on room dispose: clears timers
```

`options` are the room options, already parsed with `definition.options` (the host does this once, before building the runtime).
`host` is a `RuntimeHost`: seat list, `send`, `broadcast`, `showTo`/`hideFrom`, `kick`, `publishOptions`, `now`, `rng`,
`activateWaitingPlayers`, and `setTimeout`/`clearTimeout`, which pass a tagged `TimerHandle` (a number) between them (the runtime's XState actor uses these as its clock).
The Colyseus server implements it; tests use `FakeHost` from `@openparty/core/testing`.

### Unit-testing phases without a server
`FakeHost` is a `RuntimeHost` with a manual clock, so phase rules are tested fast and deterministically against your real state schema:

```ts
import { GameRuntime } from "@openparty/core";
import { FakeHost } from "@openparty/core/testing";

const host = new FakeHost();
host.seat("p1"); host.seat("p2");                        // first seat is the host; all ready and active
const runtime = new GameRuntime({ definition: ButtonGame, state: new ButtonState(), options: {}, host });
runtime.dispatch("p1", { type: "START_GAME" });           // the host starts the game
runtime.dispatch("p1", { type: "PRESS" });
host.advance(3_000);                                      // fires due phase timers
host.errorsTo("p1");                                      // rejections the player received
host.views, host.sent, host.broadcasts, host.kicked, host.published   // everything the host was asked to do
host.rng = () => 0.99;                                    // steer random choices
host.timerLatenessMs = 16;                                // make every timer fire late, like a grid-quantized clock
```

`TestTable` wraps that setup (seats `p1..pN`, the real runtime, a manual clock). Extend it with your game's scenario steps:

```ts
import { TestTable } from "@openparty/core/testing";

class ButtonTable extends TestTable<ButtonState, ButtonPrivate, ButtonOptions> {
  constructor(players = 3) {
    super({ definition: ButtonGame, state: new ButtonState(), options: {}, players });
  }

  everyonePresses(): void {
    for (const id of this.ids()) this.act(id, "PRESS");
  }
}

const table = new ButtonTable();
table.start();                       // p1 sends START_GAME; returns the ServerError if refused
table.everyonePresses();
table.act("p9", "PRESS");            // returns the refusal, or undefined
table.errors("p1");                  // every ERROR p1 received
table.tick(3_000);                   // advances the manual clock
table.drop("p2"); table.rejoin("p2"); table.leave("p3"); table.joinLate("p5");
table.phase; table.priv; table.state; table.host;
```

### Structuring a bigger game
Keep each phase in its own file exporting a `PhaseDefinition`, and let `defineGame` only assemble them. Put decisions that need no
context (pairing, scoring, eligibility, tallies) in pure functions that take plain data and the rng, so they are testable
without the runtime; phases are thin glue that reads the context, calls them, and writes the state. Export phase and action
names from constants so server and UI share them, and build actions with `actionFactory<State, Private, Options>()` once per
game so each handler's `payload` is inferred from its zod schema. `games/wit-clash/src` is the worked example.

Scores live in a `Record<playerId, number>` mutated only through `awardPoints(scores, playerId, points)`. `leaderboard(scores)` lists them best first (ties by `playerId`). `composeLeaderboard({ scores, seatedNames, rememberedNames, ids? })` returns `{ playerId, name, score, hasLeft }` for everyone in `ids` and `scores` (missing scores are 0): seated players first, then leavers, each group best first; the name comes from `seatedNames`, else `rememberedNames`, else `""`. Extend each entry with your own columns for the state the clients render.

## Server

`@openparty/server` hosts any game on Colyseus. Your state class extends `BaseGameState` (`phase`, `phaseEndsAt`, `phaseDurationMs`, `roomCode`,
`serverNow`, `spectatorCount`, `options` as JSON, `notice` (a message for the room, e.g. why it is back in the lobby; games write it in `onEndGame`/`onReturnToLobby`, and the runtime sets a fixed one when a hook throws and clears it when `START_GAME` begins the next game — see "Errors at runtime"), `minPlayers`, `maxPlayers`, `players` keyed by `playerId`).
State uses `@colyseus/schema` 5's decorator-free `schema()`; no compiler flags are needed:

```ts
import { type SchemaType, schema, t } from "@colyseus/schema";

const SecretSchema = schema({ word: t.string().default("") }, "SecretSchema");

const ButtonState = BaseGameState.extend({
  winner: t.string().default(""),
  secrets: t.map(SecretSchema).view(),       // per-player, see below
}, "ButtonState");
type ButtonState = SchemaType<typeof ButtonState>;

const games = [{ roomName: "button", definition: ButtonGame, stateClass: ButtonState }];
```

Reserved field names: `phase`, `roomCode`, `phaseEndsAt`, `phaseDurationMs`, `pausedAt`, `serverNow`, `spectatorCount`, `options`, `notice`, `minPlayers`, `maxPlayers`, `canStart`, `players`. Do not reuse them in `BaseGameState.extend(...)`; Colyseus rejects the clash only at schema definition (`Duplicate 'options' definition on '<State>'`), so name a collection of voting or answer choices `choices`, not `options`. `options` stays as the room-options JSON: it is part of the synced shape every client reads, so a rename would be a breaking change with no gain.

Bun entry point (the only place that imports `bun`):

```ts
import { startServer } from "@openparty/server/bun";
await startServer({ games });   // WebSocket on PORT (2567) + /api/resolve-code on API_PORT (3001)

// Single-origin mode: one port serves the built client, the code API and the WebSocket
await startServer({ games, staticDir: "dist" });   // or env STATIC_DIR=<dir>; API_PORT ignored, one listener
```

`staticDir` (option or env `STATIC_DIR`) puts the server in single-origin mode on either runtime entry: the game port serves the built client (`index.html` at `/`, its own MIME type, 404 for a missing file or a folder or a path outside the directory, 400 for a malformed URL) and `/api/*` alongside the WebSocket, and no separate API port is bound. The shared sender is `serveStaticFile` (also what the launcher's `StaticSite` wraps); the game server must answer matchmake requests before it serves the rest, so the built client runs at `/` next to `/matchmake/*`. `apiPort` is not used in that mode (`NodeServerHandle.apiPort` reports the game port), and the different-ports guard of `startNodeServer` does not apply.

Elsewhere: `createGameServer({ games, roomCodeService?, transport?, maxPayloadBytes?, maxRooms?, maxRoomsPerAddress?, roomCodeLength?, minTextFilterLevel?, trustProxy?, reconnectMs?, emptyRoomGraceMs?, audienceSlots?, textFilter?, patchRateMs?, rateLimits?, greet?, gracefullyShutdown?, express?, logger? })` returns the Colyseus `Server`,
and `createApiHandler(roomCodeService, { allowedOrigins?, limiter?, resolveCode?, trustProxy? })` is the pure `(request, info?) => Response` behind `/api/resolve-code`: it answers with CORS allow headers only for origins in `allowedOrigins` (exact origins or `scheme://host:*` patterns — the `*` stands for a port, so digits only; `"*"` for all) — by default loopback on any port, the dev client — echoing the origin; in list mode every response also carries `Vary: Origin`, so a shared cache cannot serve one origin's CORS headers to another; a disallowed origin gets no allow headers, so the browser blocks it while non-browser callers still get the answer. An `OPTIONS` preflight is answered with 204 before spending any throttle budget. The HTTP entries (`serveApi`, the Bun `startServer`) forward the request's method and headers and pass `{ remoteAddress }` as the second argument, and they bind the code API to loopback by default: `host` (or env `HOST`) picks another interface, `allowedOrigins` (or env `ALLOWED_ORIGINS`, comma-separated, `*` for all) widens who may read it, and `trustProxy` (or env `TRUST_PROXY=true`) keys the throttle on the last hop of `X-Forwarded-For` instead of the socket address — only when every request passes a trusted reverse proxy that records the client's real address; otherwise clients behind one proxy share a single bucket, and a direct caller could split it by spoofing the header. `/healthz` answers `GET /healthz` with `200` and a fixed body (`{ "status": "ok" }`) — nothing else: no CORS headers, no `Vary: Origin`, no throttle spend, nothing about the rooms or the build. It is answered before the CORS allow-list, the preflight and the throttle, so a platform health probe (which carries no `Origin` and must never be rate-limited) sees exactly the same response on both runtime entries and in single-origin mode; a non-GET method gets `405`. Point the platform's health check at `/healthz`.

The Node entry never lets one request take the process down: a method Node's parser accepts but the `Request` constructor forbids (such as `TRACE`) gets 405, and a handler failure gets a fixed 500 JSON body — the exception is logged, not sent to the client.
`greet` (default `true`) prints the Colyseus start-up banner; `gracefullyShutdown` (default `true`) registers the Colyseus `SIGINT`/`SIGTERM` handlers that shut the server down. `bootTestServer` sets both to `false`, so a test run prints no banner and no `MaxListenersExceededWarning`; a test that starts a server itself passes the same two.
The largest accepted WebSocket frame is `maxPayloadBytes` (default `DEFAULT_MAX_PAYLOAD_BYTES`, 4096), enforced on both transports; a bigger frame closes only that connection (code 1009) and leaves the room and its other players untouched.
The number of concurrent rooms across all games is capped by `maxRooms` (default `DEFAULT_MAX_ROOMS`, 100; `Infinity` removes the cap): a create beyond the cap is refused with close code 4429 (`SERVER_FULL`, "Server is full") and existing rooms keep working; a slot frees again when one of the rooms is disposed.
The number of rooms one remote address may own is capped by `maxRoomsPerAddress` (default `DEFAULT_MAX_ROOMS_PER_ADDRESS`, 5; a whole number ≥ 1, `Infinity` removes the cap; anything else throws at startup): a create beyond the cap is refused the same way (close 4427, `ADDRESS_LIMIT`, "Too many requests from this address") and existing rooms keep working. The address is resolved at matchmake time — the last hop of `X-Forwarded-For` when `trustProxy` is on, otherwise the transport-resolved span of the request (a direct creator with neither is not capped, and the connect throttle is the honest per-address limit there). `roomCodeLength` sets the letters in a freshly generated room code (a whole number from 4 to 8, default `ROOM_CODE_LENGTH`, 4; a freshly created `RoomCodeService` gets this length, an explicitly passed service keeps its own) — online deployments should raise it (the online default is 6, ≈ 3.1e8 codes); `RoomCodeSchema` accepts the whole range and the client message and the code API's 400 both name it. `minTextFilterLevel` (`"moderate"` or `"strict"`, or any valid level) floors every game's text-filter level to that or stricter; when set without an explicit `textFilter` the server also builds the default English filter, so names and chat are checked against the floored level. `trustProxy` (default `false`) keys the per-address connect throttle and the room cap on the last hop of `X-Forwarded-For` instead of the transport-resolved address — only for a server behind a trusted reverse proxy that records the client's real address. Rate limits are configured with `rateLimits`: actions per player (default 10/s, burst 20), `SET_NAME` per player (default 2/s, burst 2), the host's `EXPORT_REPLAY` (default one per 5 s, burst 1 — the message whose handler rebuilds and hashes the whole bundle), `/api/resolve-code` per remote address (default 1/s, burst 10) and WebSocket connections per remote address (default 2/s, burst 30 — `join` bucket), plus `mode: "observe" | "enforce"` (default `"enforce"`). The code API enforces its bucket in the HTTP entries; the connection bucket is enforced at the transport's `beforeUpgrade` hook (the default transport gets it automatically; a caller-supplied `transport` must pass `beforeUpgrade` itself — see `bun.ts`): an exhausted address gets a fixed `429` with a fixed body, and the handshake is refused. The connection bucket does not scale per reconnect: a reconnect consumes one token. Actions, `SET_NAME` and a host's `EXPORT_REPLAY` are enforced in every room through one shared limiter: buckets are keyed by room, player and message type, so a reconnect cannot reset them, and they are freed when a seat leaves or the room is disposed. An action that declares its own `rateLimit` (see Actions) spends a bucket keyed by its action type instead, and does not touch the shared action bucket; a malformed envelope, an action the phase does not declare and a seatless sender of a seat action all fall back to the shared bucket, so unknown types cannot each mint one. An over-limit message is refused with `RATE_LIMITED` — pushed as `ERROR` and returned in the `ActionResult` of a request — without touching other players; the refusal happens before the runtime, so it is not logged and replay is unaffected. The code API enforces its bucket in the HTTP entries: an exhausted address gets 429 with `Retry-After` (seconds until the next token) and the CORS headers of its origin, and callers whose remote address is unknown share one bucket instead of getting unlimited access. Each limiter bounds its own memory: once it tracks more than 1024 keys, the next take forgets every bucket that has refilled to full — such a bucket answers exactly like a never-seen key, so eviction never changes an allow/deny result. In observe mode an over-limit message or request is logged through the configured `logger` (event `rate.limit`, field `key`) instead of being refused; without one it falls back to `console.warn`.

The room broadcasts state patches at 20 Hz (every 50 ms, the Colyseus default). `patchRateMs` (a whole number from 10 to 1000, so 100 Hz to 1 Hz) changes that cadence for every room on the server; a value outside the range throws at startup. Omitted keeps the library default. It bounds how often clients see a change, not how often the server computes it — `onTick` keeps its own `tickMs` (see Timers).

Clients join with `{ playerId, name?, seatSecret? }` (`spectator: true` for a TV display: no seat, counted in `spectatorCount`; spectators need no secret). A spectator must not reuse an already-seated `playerId`: such a join is refused with `4406 "Seat is taken"`, and a spectator holding an id that later gets seated is evicted with the same code.
Create a watch-only room with the framework option `seats: string[]` (the playerIds allowed to take a seat): any other non-spectator join is refused with `4404 "This room is watch-only"`, spectators still join. It is not a game option and is not published in `state.options`.
`SET_NAME` readies a seat (a name another seat has is refused with `NAME_TAKEN`; a join-time `name` that is taken is ignored and the seat joins unnamed). With a `textFilter` on `createGameServer`, names are also checked against it at the level of the game's `filterLevel` over the room's current options (default `"off"`): a join with a filtered name is refused with close code 4405 (`CONTENT_REJECTED`) and a `SET_NAME` with one is refused with `CONTENT_REJECTED` and the filter's reason, keeping the old name; a level raised mid-lobby applies to the next `SET_NAME`, not to names already set. A room is kept alive only by connected seats: once the last one is gone for `emptyRoomGraceMs`, the room is disposed and any spectators are disconnected. `ACTION` carries your actions (`room.send` or `room.request`, see Actions). `EXPORT_REPLAY` (host only, via `room.request`) answers with the room's replay bundle — see **Bundles** under Action log and replay; a non-host gets an `UNAUTHORIZED` refusal. A dropped connection holds the seat for `reconnectMs`: a token reconnect, or a new session presenting the same `playerId` and that seat's `seatSecret`, resumes it.
Every non-spectator join must present a `seatSecret`: the server stores its sha256 per seat (never in synced state) and refuses a missing or wrong one with `4406 "Seat is taken"` — including the first join of a new player, so there is no migration for secretless clients.
A matching secret takes the seat over even while the old owner is still connected: the new session binds to it and the old one is closed with `4409 "Your seat was opened on another device"`.
A mid-game joiner is seated inactive.
When the host leaves or drops, the role moves to a connected seat that is active and ready, else one that is ready, else any connected seat.
Spectators get no reconnection window; they simply rejoin.
A room admits at most `maxPlayers + audienceSlots` connections in total (default 32 audience slots, `DEFAULT_AUDIENCE_SLOTS`; set `audienceSlots` on `createGameServer`). Once the total is reached Colyseus locks the room's listing and further joins are refused at matchmaking time: the client gets a matchmake error (`"room … is locked"`, code 522), not a join close code.

### Private state with StateView
Tag a synced field `.view()`, put per-player entries in it, and reveal each with `ctx.showTo(playerId, entry)`;
`ctx.hideFrom` revokes. The room remembers what each player may see and re-applies it on every reconnect, so nothing is resent.
Call `hideFrom` before you delete an entry, or the room will try to re-add it on reconnect.

The boundary is enforced mechanically at startup: `createGameServer` checks every hosted state class and fails loudly —
naming the class and every offending field — if a field is neither tagged `.view()` nor listed in the game's
`publicFields` (fields of `BaseGameState` are always allowed; nested schema classes inherit their holding field's
visibility). Declare the list on `HostedGame.publicFields`, or on the game-kit declaration's `publicFields`, which is
handed to the server. A state class with no own fields beyond `BaseGameState` needs no list.

### Testing a game
```ts
import { bootTestServer, waitUntil, collectMessages, seatPlayers, stateOf, waitForOwnEntry } from "@openparty/server/testing";

const t = await bootTestServer({ games });            // free port, default transport, short reconnect window
const room = await t.createRoom("button");            // server-side Room: inspect room.state
const alice = await t.join(room, { playerId: "player-0001" });
alice.send("SET_NAME", "Alice");
alice.send("ACTION", { type: "PRESS" });
await waitUntil(() => room.state.phase === "Done", "finished");
await t.shutdown();                                    // t.cleanup() between tests
```
`t.joinAs(room, { playerId }, ButtonState)` joins with a typed client state. `seatPlayers` joins and names several players
(`player-0001`, from `testPlayerId(n)`) and waits until the server sees each ready; `stateOf` reads the server-side state without a cast:

```ts
const [ann, bob] = await seatPlayers(t, room, { stateClass: ButtonState, count: 2, start: true });
ann.act("PRESS");                                      // ACTION { type: "PRESS" }
await waitUntil(() => stateOf(room, ButtonState).winner === ann.playerId, "winner");
ann.client.state.winner;                               // the client's own typed view
bob.errors;                                            // every well-formed ERROR bob received
```
`joinPlayer(t, room, n, stateClass)` joins one player without a name; `TestPlayer.setName(name?)` readies it.
Every join sends a seat secret: `t.seatSecretFor(playerId)` returns the stable per-player-id value, so a test reconnect presents the same one.
`waitForOwnEntry(state, playerId, pick)` polls until the client's decoded state holds exactly one `.view()` entry keyed by `playerId`, and fails with a label when another player's entry shows up (an isolation violation).
A runnable example is the fixture in `packages/server/tests/fixtures/buzzer.ts`.

## Client SDK

`@openparty/game-client` is a Svelte 5 SDK with no knowledge of any game. It depends on `@openparty/shared`, `@colyseus/sdk` and `svelte`.

```ts
import { GameConnectionManager } from "@openparty/game-client";

const manager = new GameConnectionManager<ButtonState>({
  endpoint: "http://localhost:2567",   // game server
  roomName: "button",                  // as registered with createGameServer
  apiPort: 3001,                       // /api/resolve-code, default 3001 (ignored with apiBase)
  storagePrefix: "button",             // browser storage namespace
  rootSchema: ButtonState,             // your state class (browser-safe: see below)
  syncTimeoutMs: 10000,                // optional: give up if the first state takes longer (default 10000)
  reconnectTimeoutMs: 15000,           // optional: give up on a dropped connection after this long (default 15000)
  logger: console.warn,                // optional: receives the exception behind a local action failure (default console.warn)
});
manager.onMessage("FIRST", (payload) => { /* register pushed messages before connecting */ }); // payload: unknown by default
await manager.resume();                // page load: stored token, then stored room code
await manager.create();                // or: await manager.join("ABCD") / joinAsSpectator("ABCD")
manager.setName("Ada");
const result = await manager.sendAction("PRESS", { power: 3 });
```

Every game's `main.ts` wires the manager through `clientConfig`: it returns a `resolveEndpoints()` that derives the endpoints from the page's host and protocol with the `VITE_*` build-env overrides, plus the share-link readers. With `VITE_SAME_ORIGIN` set (what `launch:prod` builds with), `resolveEndpoints()` instead returns `window.location.origin` for both `endpoint` and `apiBase` — the same port serves the client, the code API and the game server, so the page needs nothing else. `apiBase` is the origin the client reads codes from (`<apiBase>/api/resolve-code`); `apiPort` is ignored whenever `apiBase` is set, and the manager prefers `apiBase` over it.

| Member | |
|---|---|
| `status` | `"idle" \| "connecting" \| "connected" \| "reconnecting" \| "disconnected"` (`$state`) |
| `playerId` | stable UUID kept in `localStorage` under `${storagePrefix}.playerId` |
| seat secret | sent on every `join`: two UUIDs joined, generated once per session and kept in `localStorage` under `${storagePrefix}.seatSecret`. Cleared with the rest of the session when leaving, so a re-join gets a fresh one |
| `state` | the room's state, or `undefined` outside a room; reactive (below) |
| `roomCode`, `isHost`, `isSpectator`, `me()` | from `state`; `me()` is your `PlayerSchema` seat (`undefined` for spectators); `isSpectator` is true in a room without a seat |
| `create(opts?)`, `join(code, opts?)`, `joinAsSpectator(code)`, `resume()`, `leave()` | connect and disconnect. `create`/`join`/`resume` resolve once the first state has arrived. `join` throws with the server's reason for an unknown code. The newest connect wins: an older one still in flight rejects with "Connection cancelled", as does one interrupted by `leave()`/`dispose()`. A first state that never arrives rejects with a timeout |
| `setName(name)` | `SET_NAME`; readies the seat |
| `sendAction(type, payload?)` | `Promise<ActionResult>`, see below |
| `lastServerError`, `dismissError()` | last rejected action or pushed `ERROR` (`$state`), for a toast. A kick arrives as `KICKED`, after which `status` is `"disconnected"` |
| `onMessage(type, cb)` | returns an unsubscribe function; survives room changes. Pass a second generic, `GameConnectionManager<State, Events>`, with `Events` mapping message names to payload types, and `type` is limited to those names and `cb` gets the matching payload; the default accepts any name with an `unknown` payload |
| `countdown()` | a `Countdown` (`secondsLeft`, `isUrgent`, `isExpired`) to `phaseEndsAt`, corrected for client clock skew; ticks only while read in a Svelte effect. The urgent rule (more than 0 and at most 10 seconds left) is also exported as `isUrgent(secondsLeft)` from `@openparty/game-client` |
| `clock` | a `ServerClock` estimate of the server's current time (`now()`) from `state.serverNow`, refined by the round-trip time (`RoomLike.ping`) on join and every 30 s while read. It falls back to local time before the first sample and never moves backwards; use it to drive client motion instead of `Date.now()` |
| `dispose()` | stop listening and close without forgetting the session |

### Browser-safe state classes
`BaseGameState` and `PlayerSchema` live in `@openparty/shared/schema` (re-exported by `@openparty/server`). Import them from there in your game's
`state.ts` so the browser bundle never reaches `@colyseus/core`. `@colyseus/schema` is allowed in `shared/schema` and in a game's `state.ts`; `@colyseus/core` only in `server`. Also there: `syncedJsonOf(state)` — plain JSON of a synced schema state with `.view()` fields dropped at every level (arrays and maps serialized item by item); the server uses it for replay snapshots.

### Reactivity
Reading `manager.state` (or anything reached through it) inside `$derived`, `$effect` or a template re-runs on every patch.
The manager subscribes to `room.onStateChange` while something is reading and unsubscribes when the last reader goes away.
Colyseus mutates schema instances in place, so one trap remains: a `$derived` that returns a schema instance (`$derived(state.matchups[i])`)
is deduplicated by identity and its readers never re-run. Expose plain getters, or derive primitives and fresh snapshots (`[...state.items].map(...)`).

### sendAction results
`sendAction` uses `room.request`, so it resolves with the server's verdict: `{ ok: true }` or `{ ok: false, error }` (`error` is a `ServerError`).
Rejections are also kept in `lastServerError`. A local failure resolves as `{ ok: false, error }` and never throws: `NOT_CONNECTED` (no room), `CONNECTION_LOST`
(the request rejected: timeout, connection closed) or `BAD_REPLY` (not an `ActionResult`). Each has its own fixed `CLIENT_MESSAGES` text;
the exception goes to the `logger` option (default `console.warn`), never to `lastServerError`.

### Reconnects
The Colyseus SDK reconnects by itself after a dropped connection and keeps the `Room`, `room.state` and every schema instance (views included).
The manager shows `status === "reconnecting"` meanwhile and `"connected"` again afterwards; nothing is re-bound. If a drop outlasts `reconnectTimeoutMs`
(default 15000 ms), the manager declares the connection lost: `status` becomes `"disconnected"`, `lastServerError` carries the `CONNECTION_LOST`
fixed text and the room is detached — the stored session is kept, so `resume()` can reclaim the seat later (the server may still hold it).
`status` becomes `"disconnected"` when the server ends the session for good (kick, room closed, retries exhausted). After a page reload call `resume()`: it uses the
reconnection token in `sessionStorage`, then falls back to the room code in `localStorage` (the server reattaches the seat by `playerId`).
A client that joined with `joinAsSpectator` is remembered as a spectator and `resume()` rejoins it as one by code, never as a seated player.
A failed `resume()` keeps the stored session so a later retry can reclaim the seat, unless an attempt was definitively refused (seat taken, room not found, kicked or seat removed, version mismatch, join refused, watch-only, full or invalid options), which clears it.
`leave()` forgets the room code, token and spectator flag (a reload does not rejoin) and sets `status` to `"disconnected"`.
Joins are de-duplicated per code and mode, so watching and playing the same room are different joins and the newest wins.

### Sound and animation hooks
`manager.feedback` is a typed event stream for attaching sound or animation; the framework ships no assets. Every event carries a `reducedMotion`
flag (read live from `prefers-reduced-motion`, injectable through the `matchMedia` option for tests) so a game can choose quiet or subtle feedback:
`{ type: "phase", from, to }` when `state.phase` changes (the first phase observed after connecting — or after the first listener subscribes — is the
silent baseline), `{ type: "urgent" }` once per phase when the countdown enters its last ten seconds, and `{ type: "message", name, payload }` for
server broadcasts whose name the game registered with `onMessage`. `manager.feedback.on(type, callback)` returns an unsubscribe. The manager runs
its state watchers (phase observation and urgency timer) only while at least one `phase` or `urgent` listener exists — they start on the first
subscription and stop when the last one leaves; `hasListeners(type)` reports subscribers and `onChange(callback)` fires on every count change.

### Server clock and tweened motion
`manager.clock` is a `ServerClock`: an estimate of the server's current time from `state.serverNow`. It anchors on each new reading, counts half the measured round-trip time (`RoomLike.ping`, sampled on join and every 30 s while the clock is read) as the one-way delay, and advances with the local clock in between. `clock.now()` returns the estimate in ms — local time before the first reading and never below the previous call; `clock.isSynced` says whether a reading has arrived. `countdown()` and the urgency feedback use the same anchoring, so a screen can drive motion from `clock.now()` instead of `Date.now()`. A custom `RoomLike` must implement `ping(callback: (ms: number) => void)`.

For a movement the server wrote once — start time, duration and endpoints — pass the clock to `@openparty/game-ui`'s `Tween` (see Game UI viewmodels) rather than streaming every position.

### Testing UI code
`@openparty/game-client/testing` has `StubRoom`, an in-memory room around a real state object. `manager.attach(new StubRoom(state))`, mutate the state,
call `room.patch()`. `room.requests`/`room.sent` record what the UI sent, `room.reply` sets the answer to `request`, and `push`, `dropConnection`,
`reconnected`, `closed` fire server events. `connectedClient` builds the usual fixture in one call, and `fakeFetch` stands in for the network:

```ts
import { addSeat, connectedClient, fakeFetch } from "@openparty/game-client/testing";
import { vi } from "vitest";

const c = connectedClient({
  stateClass: ButtonState,
  seat: { role: "host", name: "Ann" },                 // this client's seat; the name defaults to "Me"
  phase: "Round",                                      // default "Lobby"
  setup: (state) => { state.winner = "p2"; },          // before the manager attaches
});
addSeat(c.state, "other");                              // a ready, active, connected player
c.state.winner = "other"; c.patch();                    // as Colyseus would after a patch
c.manager; c.room; c.me;

const net = fakeFetch({ roomId: "r1" });                // an Error or a string rejects instead
vi.stubGlobal("fetch", net.fetch);
net.urls;                                               // every URL requested
```

Integration tests boot a real server with `bootTestServer` from `@openparty/server/testing`
(`t.endpoint`, and `await t.serveApi()` for the code-resolution API) and use real managers. Add `"@openparty/game-client/test-setup"` to the
vitest `setupFiles`: it shims the storages and makes the SDK use `ws` under jsdom.

## Game UI viewmodels

`@openparty/game-ui` holds the generic client viewmodels (Svelte 5 runes, no components), typed on `GameConnectionManager<TState extends BaseGameState>`. Import it through the `svelte` export condition (Vite with the Svelte plugin), like `game-client`.

| Class | What |
|---|---|
| `NameField` | A text draft that sends `setName` after a pause in typing (`new NameField(manager, debounceMs = 250)`). |
| `GameControlsViewModel` | Leave and host-only end-game menu, visible in every phase except the lobby. |
| `HowToPlayViewModel` | `(@experimental)` The how-to-play sheet: open state, step index (next/back/goTo wrap within `stepCount()`), once-per-browser auto-open (the seen flag under `${storagePrefix}.howToPlaySeen`, a throwing storage degrades to once per page load) and the seatless carousel timer (`new HowToPlayViewModel(manager, { storage, storagePrefix, intervalMs? = 8000, timer? }, stepCount?)`). |
| `WelcomeViewModel` | The join screen: host, join by room code, watch as a TV, and auto-join from a `?code=` or `?tv=` link (`new WelcomeViewModel(manager, urlCode?, urlTvCode?)`). |
| `LobbySettingsViewModel` | The host's options form, generated from the game's options schema (`OptionFields` builds the fields). |
| `OptionsReader` | The published options, parsed once per state change: `new OptionsReader(manager, schema, defaults?)` exposes reactive `current`, falling back to `defaults` or the schema's `.default()`s. |
| `PhaseClock` | A phase's server countdown plus its configured length: `new PhaseClock(manager, announceAt?)` exposes `secondsLeft`, `isUrgent`, `announcement` (30/10/5 by default) and a `totalSeconds` getter read from `state.phaseDurationMs` (falls back to `secondsLeft` when the phase has no published duration). |
| `Tween` | `(@experimental)` Interpolates a movement the server wrote once: `new Tween({ from, to \| path, startedAt, durationMs }, clock, { reducedMotion? })` with `startedAt` on the server clock; reactive `position` (`{ x, y }`) and `progress`, measured along a `path` by distance, clamped to the ends, straight to the end under reduced motion. Reads `clock.now()` (pass `manager.clock`), never `Date.now()`. |
| `TypingReporter` | One typing message per change: `new TypingReporter(send, idleMs = 2500)`; call `keystroke()` per key and `stop()` on submit or teardown. |
| `SoundPolicy` | The sound gate: off by default, one persisted toggle (stored under the game's `storagePrefix`), nothing plays before the first tap. `new SoundPolicy({ storage, storagePrefix, target })`; reactive `enabled`, `unlocked`, `canPlay` and `toggle()`; `dispose()` removes the gesture listeners. A throwing or empty storage degrades to off. |
| `AppRouter` | Routes the connection status and room phase to a screen of your screen table (see below). `createAppRouter(manager, screens)` builds one. |
| `WaitingRoomViewModel` | The lobby: seats (`LobbyPlayer`), ready count, host-only start and kick (with confirmation), name field, share URL, copy code (`copyCode()` / `copyState` / `copyStatusText`) plus copy link (`copyLink()` / `linkCopyState` / `linkCopyStatusText`, copying `shareUrl`), the `isOnline` badge (true when the page is served from a `location().origin` that is not loopback, private-range or `.local`), `notice`. An optional second argument `{ location?, clipboard? }` replaces the defaults (`window.location`, `navigator.clipboard`, read lazily) for non-browser hosts and tests. |

The waiting room reads `players`, `minPlayers`, `maxPlayers`, `canStart`, `spectatorCount` and `notice` from `BaseGameState`. A game sets `notice` (for example in `onEndGame` or `onReturnToLobby`) to say why the room is back in the lobby; the runtime also writes a fixed message when a hook throws (see "Errors at runtime") and clears it when the next game starts, and the waiting room shows whatever is there.

The game plugs its rules in through the constructor. `GameControlsViewModel` takes an `isGameOver` predicate (default: never over); the host cannot end a game that is over:

```ts
import { GameControlsViewModel as GameControlsBase } from "@openparty/game-ui";

export class GameControlsViewModel extends GameControlsBase<ButtonState> {
  constructor(manager: GameConnectionManager<ButtonState>) {
    super(manager, (state) => state.phase === "Done");
  }
}
```

`LobbySettingsViewModel` takes the same options schema you pass to `defineGame`, optional `defaults` shown until the server publishes valid options, and optional `labels`. Every bounded numeric option (`.min()` and `.max()`) appears as a number input — step 1 for integers, the schema's `multipleOf` when present, else `any`; every boolean option appears as a checkbox; a string-enum option (`z.enum([...])`) appears as a row of choice buttons, one per value; every plain string option appears as a text input (bounded by `maxlength` when the schema bounds it) — all with no UI work. Options the form cannot render (unbounded numbers, arrays, objects, enums with non-string choices) are skipped and reported to the optional `onUnsupported(key, reason)` config — by default a console warning, once per key per instance. A field is labelled from its camelCase key ("Turn seconds") unless `labels` overrides it:

```ts
import { LobbySettingsViewModel as LobbySettingsBase } from "@openparty/game-ui";

export class LobbySettingsViewModel extends LobbySettingsBase<ButtonState> {
  constructor(manager: GameConnectionManager<ButtonState>) {
    super(manager, {
      schema: ButtonOptionsSchema,
      defaults: { turnSeconds: 20 },
      labels: { turnSeconds: "Seconds per turn" },
    });
  }
}
```

`createAppRouter(manager, screens)` is the app shell's router. `screens` maps each phase name to your component and an optional `banner` (shown for a moment when the room enters the phase). `router.screen` is a `Route`: `welcome` (not connected), `connecting` (a phase missing from the table), `join-next-round` (a seat marked inactive outside the lobby) or `phase`. A client with no seat (the TV) passes through to the phase screen; `reconnecting` keeps the current screen. Also exposed: `screenKey`, `banner`, `phase`, `isSpectator`, `isReconnecting`, `roomCode`, `error` and `dismissError()`.

The router drives `GameShell` (from `@openparty/game-ui/components`), the chrome every screen sits in: header (wordmark, room code, `GameControls`), a reconnecting bar that dims and `inert`s the game view, a dismissible error toast, the routed screen inside `.screen`, and the phase banner. It takes one snippet per route kind — `welcome`, `joinNextRound`, `phase(phase)` (the phase name, for indexing your own table) and `wordmark`:

```svelte
<script lang="ts">
  import { LOBBY_PHASE } from "@openparty/shared";
  import { GameControlsViewModel, createAppRouter } from "@openparty/game-ui";
  import { GameShell } from "@openparty/game-ui/components";
  import { untrack } from "svelte";
  import JoinNextRound from "./JoinNextRound.svelte";
  import Lobby from "./Lobby.svelte";
  import Round from "./Round.svelte";
  import Welcome from "./Welcome.svelte";
  import { manager } from "./manager.js";
  import { isGameOver } from "../src/isGameOver.js";

  const SCREENS = {
    [LOBBY_PHASE]: { component: Lobby, waitingLabel: "Waiting in the lobby", banner: "" },
    Round: { component: Round, waitingLabel: "Playing a round", banner: "GO!" },
  } satisfies Record<string, { component: unknown; waitingLabel: string; banner?: string }>;

  const router = untrack(() => createAppRouter(manager, SCREENS));
  const controls = untrack(() => new GameControlsViewModel(manager, isGameOver));
</script>

<GameShell router={router} controls={controls}>
  {#snippet wordmark()}MyGame{/snippet}
  {#snippet welcome()}<Welcome {manager} />{/snippet}
  {#snippet joinNextRound()}<JoinNextRound {manager} />{/snippet}
  {#snippet phase(phase)}
    {@const Screen = SCREENS[phase].component}
    <Screen {manager} />
  {/snippet}
</GameShell>
```

On every screen change (never on the initial mount) the shell moves focus to the first heading matching `headingSelector` (default `.screen h1, .screen h2`) inside the new screen — unless a form field that just mounted already took its own focus — and falls back to the `.screen` container. The shell renders structure only; style its stable class names (`header .wordmark`, `.room-chip`, `.phase-banner span`, `.screen .wordmark`) with global rules in `app.css`, in ascending specificity order (a component's scoped `<style>` cannot reach your snippet content).

To change a rule, subclass it and override a member, for example `banner`: `class AppViewModel extends AppRouter<ButtonState, typeof SCREENS> { override get banner() { ... } }` (`manager` and `screens` are `protected`).

Write text that mixes literals and values as one template literal, `{`${choice.name} - ${choice.votes} votes`}`, never `{choice.name} - {choice.votes} votes`. Svelte guards each bare interpolation in mixed text with `?? ''`, and the unreachable fallback is a phantom uncovered branch that fails the 100% coverage gate. A single `{expr}` is safe. Details: `docs/framework/troubleshooting.md`; `packages/config/tests/svelte.test.ts` pins the compiler behaviour.

### Components

`@openparty/game-ui/components` ships Svelte 5 source (no build step; import through the `svelte` export condition). `PlayerSticker` and `QrCode` have helpers on the main entry: `playerSticker`, `stickerLetter`, `qrCode`. Round-based screens share the "Round 2 of 3" label from the main entry's `roundLabel(round, total)`. `Podium` takes steps from `podiumSteps(rankRows(rows))`: `rankRows` adds competition ranks (1, 1, 3) to rows already in leaderboard order (a new rank group starts where `hasLeft` changes); `leaders` picks the seated rank-1 rows — empty when the list is empty or the top score is 0, so a leaver tied on score never counts as a co-leader; `podiumSteps` keeps the top three rank groups among seated rows, labelled "1st"/"2nd"/"3rd", in display order second, first, third. Rows are `PodiumRow` (`playerId`, `name`, `score`, `rank`, `hasLeft`, `isMe`). Count words come from `plural(count, one, other?)`: `one` for 1, `other` (default `${one}s`) otherwise.

| Component | Props |
|---|---|
| `GameShell` | `router: AppRouter<TState, TScreens>`, `controls: GameControlsViewModel<TState>`, `headingSelector?: string`; snippets `wordmark`, `welcome`, `joinNextRound`, `phase(phase)` |
| `WelcomeScreen` | `vm: WelcomeViewModel<TState>`, `title: string`, `tagline: string`, `hero?: Snippet` (replaces the wordmark and tagline), `howToPlay?: Snippet` (rendered at the bottom of the screen); owns the `autoJoinIfRequested()` effect for share links |
| `LobbyScreen` | `vm: WaitingRoomViewModel<TState>`, `settings?: LobbySettingsViewModel<TState>` (rendered below the players), `extra?: Snippet` (rendered below the settings); every label from the `UiStrings` table, the Online / LAN badge and the copy-link button next to the share link (hosts only), chips styled by the game |
| `StatusPanel` | `title: string`, `detail?: string`, `tone: "wait" \| "done" \| "info"`, `heading?: boolean` (renders the title as a focusable `h2` for screen-change focus) |
| `Timer` | `seconds: number`, `fraction: number` (0 to 1; from `PhaseClock.fraction`), `announcement?: string` (polite live region text) |
| `PhaseTimer` | `clock: PhaseClock` — renders the `Timer` from the clock's seconds, fraction and announcement |
| `PhaseBar` | `clock: PhaseClock` — a "next up in Ns" label (from `UiStrings.nextUpIn`) over a draining track |
| `ScreenTitle` | `title: string`, `hint?: string` — a focusable heading (the `h1` carries `tabindex="-1"`) with a wavy underline |
| `ProgressStrip` | `rows: ProgressRow[]` (`playerId`, `name`, `answered`, `expected`, `done`, `typing`, `isMe`), `label: string` (the list's accessible name); done and typing marks from `UiStrings` |
| `ChoiceBoard` | `choices: { id, text, picked?, own?, label? }[]`, `canVote: boolean`, `onvote(id)`, `versus?: string` (a divider before the second choice); stamp and `aria-pressed` on the picked one, disabled chip on the own one, switch hint while the pick can still change |
| `DraftBox` | `value: string`, `label: string` (the textarea's accessible name), `maxLength: number`, `remaining: number`, `oninput(value)`, `onsubmit()`, `placeholder?: string`, `rejection?: string` (a non-empty value renders as a `role="alert"` line above the box); Enter submits (Shift+Enter inserts a newline, `enterkeyhint="send"`), counter chip from `UiStrings.charsLeft` |
| `PlayerSticker` | `name: string`, `playerId: string`, `size?: number` (default 44), `ghost?: boolean` |
| `Podium` | `steps: PodiumStep<TRow>[]` (from `podiumSteps`), `extra?: Snippet<[TRow]>` (rendered per occupant, e.g. a chip) |
| `QrCode` | `text: string` |
| `ActionBar` | `children: Snippet` |
| `NameInput` | `field: NameField`, `focus?: boolean` |
| `SoundToggle` | `policy: SoundPolicy`, `on?: string`, `off?: string` (labels, default "Sound on"/"Sound off"); a native `type="button"` with `aria-pressed` |
| `LobbySettings` | `vm: LobbySettingsViewModel<TState>` |
| `GameControls` | `vm: GameControlsViewModel<TState>`, `howToPlay?: Snippet` (rendered inside the controls bar) |
| `HowToPlay` | `(@experimental)` `vm: HowToPlayViewModel`, `steps: readonly { title, body, illustration?: Snippet, example?: Snippet }[]`; a dialog for seated players (auto-opened once per browser, focus-trapped, background inert, Escape or the close button) and an auto-advancing carousel for seatless viewers that stops for good on user input; renders nothing without steps |
| `HowToPlayButton` | `(@experimental)` `vm: HowToPlayViewModel` — the "How to play" button that opens the sheet |

`LobbySettings` and `GameControls` render a viewmodel the game builds and passes in (`untrack(() => new GameControlsViewModel(manager, isGameOver))`).

### How to play

The how-to-play sheet is one `HowToPlayViewModel` per game plus two components. The game owns the content — an array of steps, each `{ title, body }` that must read without its optional `illustration` and `example` snippets — and the package owns the chrome: a focus-trapped dialog with a dot row and next/back for seated players (auto-opened once per browser, the seen flag under `${storagePrefix}.howToPlaySeen`, closed by Escape or the close button, focus returned to the opener, the background inert while open), and an auto-advancing carousel for seatless viewers that never takes focus or blocks the lobby and stops for good on user input. The step cross-fade runs only under `prefers-reduced-motion: no-preference`.

```svelte
<script lang="ts">
  import { HowToPlayViewModel } from "@openparty/game-ui";
  import { HowToPlay, HowToPlayButton } from "@openparty/game-ui/components";

  const howTo = untrack(() => new HowToPlayViewModel(manager, { storage: localStorage, storagePrefix }, () => STEPS.length));
</script>

<HowToPlay vm={howTo} steps={STEPS} />
<HowToPlayButton vm={howTo} /> <!-- or pass it as the howToPlay snippet of GameControls / WelcomeScreen -->
```

```svelte
<script lang="ts">
  import { ActionBar, StatusPanel, Timer } from "@openparty/game-ui/components";
</script>

<Timer seconds={12} fraction={0.4} />
<StatusPanel title="Waiting for players" tone="wait" />
<ActionBar><button type="button" class="btn">Go</button></ActionBar>
```

Theming contract: the package ships two stylesheets — `@openparty/game-ui/theme-contract.css`, a working baseline of every variable below (plus `.sr-only`), and `@openparty/game-ui/base.css`, the look every framework component needs (cards, tape, chips, stickers, buttons, notices, the hand font class, reduced-motion guards) built on those tokens. Import both first in your `app.css`, then override what you want to change. Chrome — the framework components' look (lobby, join overlays, scoreboard/podium, game controls, timer) — is themed through these variables; artwork — your screens and cards — is yours to design.

- Custom properties: `--ink`, `--ink-soft`, `--white`, `--paper`, `--color-1` to `--color-4`, `--accent`, `--danger`, `--disabled`, `--tape-1` to `--tape-4` (`StatusPanel` sets `--tape` itself), `--fs-1` to `--fs-6`, `--font-display`, `--font-hand`, `--font-body`, `--outline`, `--radius-card`, `--radius-btn`, `--radius-pill`, `--scrap-shadow`, `--podium-block-height-1`, `--podium-block-height-2`, `--podium-block-height-3`, `--scale`, `--timer-size`, `--screen-pad-x`, `--screen-pad-y` (`ActionBar` reads the padding tokens to bleed its sticky bar into the screen).
- Global classes: `card`, `taped`, `sticker`, `hand`, `chip` and its variants, the `btn` family, `notice`, `sr-only` ship with the stylesheets; the game still defines the app-shell faces `wordmark` and `room-chip`. `ActionBar` styles its own bar (hidden on TV displays).

## Bots

`@openparty/bots` plays any game. You write a `BotStrategy` (what a bot does in your phases); the package joins, names, paces,
de-duplicates, hosts and reports outcomes.

```ts
import { BotTable, DemoTable, joinBots, type BotKit, type BotStrategy } from "@openparty/bots";

const pressBot: BotStrategy<ButtonState> = {
  play: (turn) => {
    if (turn.state.phase === "Round") turn.once("press", () => turn.later("react", () => turn.act("PRESS")));
  },
};

export const buttonKit: BotKit<ButtonState> = { roomName: "button", stateClass: ButtonState, strategy: pressBot };
```

`play(turn)` runs on every state change; optional `host(turn)` runs first when the bot hosts (after the built-in `START_GAME`
once `canStart` holds and `host.expectedPlayers` seats are named). `turn` has:

| Member | What |
|---|---|
| `state`, `playerId`, `name` | the synced state and this bot |
| `skill` | this bot's skill, 0..1 (default 0.5) — see below |
| `once(key, run)` | runs `run` the first time `key` is seen in this phase |
| `later(speed, run)` | runs `run` after a `"think"`, `"react"` or `[min, max]` ms delay; cancelled on phase change or leave |
| `every(ms, run)` | runs `run` every `ms` — rescheduling after each run — while the phase is unchanged and the bot stays in the room; a throwing `run` is logged through `log` (when set) and stops the cadence; a synchronously-fired scheduler ends the cadence after the first firing instead of recursing (`@experimental`) |
| `act(type, payload?, note?)` | sends an action; the result goes to `log` and `onOutcome` |
| `pick(items)` | a random item, `undefined` for an empty list |

**Skill and cadence** (`@experimental`, for reflex rounds). `BotOptions.skill` (0..1, default 0.5) scales how fast a bot plays: the ranges drawn for `later("think")` and `later("react")` are multiplied by `1.5 - skill` — 1.5× at skill 0, unchanged at the default 0.5, 0.5× at skill 1 — while an explicit `[min, max]` range is never scaled. Out-of-range values are clamped to 0..1; a non-finite value falls back to 0.5. Accuracy scales through `mistakeChance(skill)` (`(1 - skill) / 2`, clamped the same way), which a strategy rolls its own random number against:

```ts
play: (turn) => {
  if (Math.random() < mistakeChance(turn.skill)) return; // this bot fumbles
  turn.every(100, () => turn.act("TAP"));
},
```

`every` is the repeating form of `later`: it reschedules after each run and its timers are cancelled with everything else on a phase change or when the bot leaves, so a cadence never outlives its phase. A throwing `run` stops the cadence (logged through `log` when one is set) instead of leaving a timer behind.

For a game with round modules (see Round modules), `composeStrategies(base, { [prefix]: strategy })` (`@experimental`) builds one `BotStrategy` from a base brain and one strategy per mount prefix. In a `<prefix>_<Phase>` phase the matching module strategy's `play` runs; any other phase uses the base `play` (the longest matching prefix wins). Both `host` hooks run when present, base first, so the base can keep handling the lobby while a module hosts its own round. Pass the composed strategy as your kit's `strategy`.

Tables take the kit plus `endpoint`, `apiPort` and optional `bot` (`BotOptions`):

```ts
const bots = await joinBots({ ...buttonKit, endpoint, apiPort, code: "ABCD", count: 3 });

const table = new BotTable({ ...buttonKit, endpoint, apiPort });
const code = await table.open();                 // empty room, watched by the table
await table.seatBots({ count: 3 });              // once a human has joined and named themselves

const demo = new DemoTable({ ...buttonKit, endpoint, apiPort, bots: 3, isFinished: (s) => s.phase === "Done" });
await demo.open();                               // watch-only room (`seats`) with a host bot
await demo.seatBots();
await demo.finished();                           // rejects if the room closes
await demo.leave();
```

Overridable: `BotOptions` `thinkMs` (default `[2000, 6000]`), `reactMs` (`[500, 2500]`), `skill` (0..1, default 0.5 — see
Skill and cadence), `rng`, `schedule(run, ms) => cancel`,
`log`, `onOutcome`, `host.expectedPlayers`; `joinBots` `nameFor(n)` (default `Bot n`, taken names skipped), `playerIds`,
`timeoutMs` (`BotTable` and `DemoTable` also take `nameFor` and `timeoutMs`); `DemoTable` `hostName`, `roomOptions`, `isFinished`. Every failure leaves the seats it took.
`joinKitBots({ kit, ... })` is the same seating with the kit passed as `kit` instead of spread.

Every entry point opens rooms through a `RoomConnector` (the interface and option types live in `@openparty/client-utils`):
pass `connector` to any of them, or let it default to `defaultConnector(endpoint, { roomName?, stateClass })`, a
`ColyseusConnector` that holds the join flow (`joinById`, wait for the state sync, claim a name) over one Colyseus client. The room code is resolved to an id once per batch — by default
`resolveRoomCode` against `apiBaseOf(endpoint, apiPort)` (injectable as `resolveCode`) — and the id goes to every join. A table
reuses its connector for the bots it seats. Example: `games/wit-clash/bots/witClashBot.ts`.

A game declares its kit once as the `botKit` field of its declaration (`gamePackage.ts`) and never joins bots by hand:
the `bun run bots <CODE> [count]` entry is a stub calling `botsCli(gamePackage)` from `@openparty/game-kit/bots`, which seats
the bots in a room made elsewhere (usage bounded by `meta.maxPlayers - 1`) and removes them on Ctrl+C.

The skill can be chosen per run instead of hard-coded: the launcher's bot tables and the `bots` command take
`--bot-skill=<0..1>` (`launch --bots=3 --bot-skill=0.8`, `launch --demo --bot-skill=0.8`, `bots <CODE> [count] --bot-skill=0.2`),
which sets `BotOptions.skill` for the bots they seat; omitted, the bots keep the default 0.5. The launcher refuses the flag
without a `--bots`/`--demo` table or on a game that declares neither, and both commands refuse a value outside 0..1.

## Terminal

`@openparty/terminal` lets a human play at a prompt. You write a `TerminalStrategy` (what to ask in each stage); the kit's `play`
entry drives it through a `TerminalPlayer` that keeps the lobby, the countdown, action replies and quitting, and a `PlaySession` that
finds or starts a server, creates or joins a room and seats bots. Rooms are opened through `GameClient`, a thin wrapper over
the bots package's default connector (`defaultConnector`, Bots). The samples here and in Launcher reuse `buttonKit`, `ButtonState` and `ButtonGame` from Bots and Minimal game.

```ts
import { type TerminalStrategy } from "@openparty/terminal";

const buttonTerminal = (): TerminalStrategy<ButtonState> => ({
  async play(turn) {
    if (turn.state.phase !== "Round") return;
    await turn.ask(`Press Enter to press!${turn.timeLeft()}`);
    await turn.send("PRESS", {}, "Pressed.");
    await turn.changed();
  },
  narrate: (state) => (state.phase === "Done" ? [`${state.winner} won`] : []),
});
```

Pass it as the declaration's `terminal` field and make the entry a stub:

```ts
// gamePackage.ts — the one declaration every entry stubs over
import { defineGamePackage } from "@openparty/game-kit";

export const buttonPackage = defineGamePackage({
  meta: { roomName: "button", minPlayers: 2, maxPlayers: 8 },
  definition: () => ButtonGame,
  stateClass: ButtonState,
  isFinished: (state) => state.phase === "Done",
  botKit: buttonKit,
  terminal: buttonTerminal,
});

// terminal/play.ts
import { play } from "@openparty/game-kit/play";
import { buttonPackage } from "../gamePackage.js";

await play(buttonPackage);   // bun run play [--bots=0..7] [--name=You] [--join=ABCD]
```

`play(turn)` runs once per stage, a stage being `stageOf(state)` (default: the phase). When the stage changes, the previous turn's
`signal` aborts and its pending `ask`/`changed` reject, so a strategy needs no cleanup. `turn` has:

| Field | What |
|---|---|
| `state`, `playerId`, `isHost` | the synced state, this player, whether they host |
| `signal` | aborts when the stage ends |
| `quitWord` | the word that leaves the game, lowercase |
| `ask(question)` | the trimmed answer; rejects when the stage ends |
| `print(line)` | prints a line |
| `send(type, payload, accepted)` | sends an action, prints `accepted` or the refusal; resolves true when accepted |
| `notify(type, payload)` | sends an action without waiting or printing |
| `changed()` | resolves on the next state change or when the stage ends |
| `timeLeft()` | `" 12s left"` from the server clock, `""` without a deadline |
| `onKey(handler)` | calls `handler(key)` for each single key press until the stage ends: raw mode, decoded as `"up"`, `"down"`, `"left"`, `"right"`, `"enter"`, `"space"`, `"escape"`, `"backspace"`, `"tab"` or the typed character |
| `frame(lines)` | redraws a block of lines in place (cursor up and clear, no scroll) |
| `quit()` | leaves the game; `run()` resolves |

Optional strategy members: `narrate(state)` returns lines to print on every state change, `lobby(turn)` replaces the built-in lobby
(host: Enter starts, `q` quits). The `play` entry parses `--bots`, `--name`, `--join`, `--endpoint` and `--api-port`, starts a server when the endpoint defaults are used and no room is joined, and exits 2 on bad arguments (as do `demo` and `bots`). `@openparty/terminal/testing` has test doubles. Example:
`games/wit-clash/terminal/witClashTerminal.ts`.

**Real-time stages** (`@experimental`). A game with a stage too fast for Enter reads keys with `onKey` and paints with
`frame`: the key listener lives until the stage's `signal` aborts, so a phase change, a quit or a throwing handler ends it; the
terminal mode is restored when the last listener is gone (raw mode is shared: registering again in the same stage releases it only when the
last listener ends). `frame` keeps the block anchored — the next call moves the cursor to the block's first line and clears
every line it drew — so a scoreboard does not scroll away. Both degrade instead of failing off a terminal: keys are refused
with a printed line and frames become plain `print` calls, so a piped stdin (a test, a CI run) and redirected output still
work while `ask` keeps its line-based behaviour.

Two constraints to know. While a stage listens, the terminal is in raw mode and Ctrl+C is swallowed: raw mode generates no
SIGINT and the decoder has no name for it, so a real-time stage whose phase never changes can only be left through a key
the strategy handles itself — the convention is the quit word (`turn.quitWord`) or Escape, handled in the same `onKey` callback.
And `ask` and `onKey` do not coexist: `onKey` removes readline's line-editing listener, so a question issued while a stage
listens would not receive keys. Either use line questions (`ask`) in the stage, or real-time keys (`onKey` + `frame`), not both.

### All-bot demo run

The `demo` entry plays one game by itself on its own server (free ports): a host bot, N more bots and a narrating spectator, then prints
`PASS` or `FAIL`. It is the regression check for a game's bot strategy: the run fails when the game does not finish in the timeout
(default 180 s), when any bot action is refused, or when the commentator's `problems(state)` reports something about the final state.

Declare what the demo needs on the declaration's `demo` field; `terminal/demo.ts` is a stub calling `demoCli(gamePackage)`:

```ts
// gamePackage.ts — the `demo` field of the declaration
demo: {
  bot: { thinkMs: [200, 900], reactMs: [100, 500] },   // pacing; kit, roomOptions and hostName also go here
  commentator: () => ({
    narrate: (state) => (state.phase === "Done" ? [`${state.winner} won`] : []),
    problems: (state) => (state.winner === "" ? ["nobody won"] : []),
  }),
},

// terminal/demo.ts
import { demoCli } from "@openparty/game-kit/demo";
import { buttonPackage } from "../gamePackage.js";

await demoCli(buttonPackage);   // bun run demo [--bots=1..7]; from the repo root: bun run demo <game>
```

`--bots N` (both the space and `=` forms) sets the bot count (default 3, bounded by `meta`; parsed by `parseDemoArgs`, so an empty value, a non-integer or an out-of-range count prints the usage and exits 2). The field's extras are all optional: `kit` (a demo-specific kit),
`roomOptions`, `hostName`, `bot` (pacing and outcome logging), `commentator` (a factory created once per run, returning
`narrate(state)` lines and optional `problems(state)` checks — a narrator with state stays fresh between runs) and `passMessage`.
Under the hood `demoCli` drives a `DemoRun` from `@openparty/terminal`. Example: `games/wit-clash/gamePackage.ts` (the Narrator narrates and checks).

## Launcher

`@openparty/launcher` starts a game's server, the code API and the client (Vite or the built `dist/`) and optionally seats a bot table
or opens a demo room. A game does not call it directly: the declaration carries what the launcher needs, and `launch.ts` is a stub:

```ts
import { fileURLToPath } from "node:url";
import { launch } from "@openparty/game-kit/launch";
import { buttonPackage } from "./gamePackage.js";

await launch(buttonPackage, { gameDir: fileURLToPath(new URL(".", import.meta.url)) });
```

`launch` builds the config from the declaration and runs it with `runLauncher`: `name` is `displayName` (or
`meta.roomName`), `bots` is the declaration's `botKit` capped at `maxPlayers - 1`, and the demo tables run `minPlayers - 1` to
`maxPlayers - 1` bots plus a host bot, finished by `isFinished`, with the declaration's `demo` extras (kit, room options, host name,
bot pacing) merged in. The port defaults live in one place — `DEFAULT_PORTS` of `@openparty/launcher`; a test fails if the Vite
preset's copy drifts — and `launch` forwards an optional `ports` (a partial of it), which the launcher pins Vite to with `--port`.

`gameDir` holds `server.ts` (run with env `PORT` and `API_PORT` in dev/host; `PORT` and `STATIC_DIR` in prod), a `package.json` with `dev` and `build` scripts, and the built `dist/`.

| Argument | What |
|---|---|
| `dev` (default) / `host` / `prod` | Vite with hot reload on 5173 / the same plus the LAN addresses guests join on / build the client with `VITE_SAME_ORIGIN=1`, then serve it on one port (3000) — the game server, the client, `/api/resolve-code` and the game WebSocket |
| `--no-browser` | do not open a browser tab |
| `--bots[=N]` | open a room for you and seat N bots (1 to `bots.max`, default `bots.default` or 3) once you have entered your name |
| `--demo[=N]` | a watch-only room that N bots plus a host bot play alone; the browser opens its TV view (`demo.min` to `demo.max`). Excludes `--bots` |
| `--bot-skill=<0..1>` | how well the bots play, 0 easy to 1 hard (default 0.5); applies to the `--bots` or `--demo` table this launch opens and is refused without one |
| `--online[=provider]` | build the client, serve it on one port and open a public URL through the given provider (bare `--online` uses the default, `cloudflared`); forces prod and is refused with dev/host; combines with `--bots`/`--demo`. Providers: `cloudflared` (default), `localhost-run`, `tailscale-funnel` |

`--online` is the internet-play flag. The provider is a `PublicUrlProvider` (`{ name, start(localPort) -> Promise<{ url, stop() }>, onEnded? }`, exported from `@openparty/launcher`); `onEnded(message)` is called when the tunnel process dies after it started. The default is the registry's `cloudflared` (a free, account-less Cloudflare Quick Tunnel: PATH first, otherwise a once-per-release download, SHA-256 digest verified against the release metadata, cached in `~/.cache/partygame/cloudflared/<version>/`, no secret stored). The registry also carries `localhost-run` (a free SSH tunnel, no account, no token; `ssh` on PATH; WebSockets verified over a live tunnel 2026-11-29) and `tailscale-funnel` (a stable `*.ts.net` name behind a Tailscale Funnel, free with an account; `tailscale` on PATH and a logged-in node on a tailnet; beta, ports 443/8443/10000 only, non-configurable bandwidth limits). A game overrides the provider with `publicUrlProvider` on the launch config. A dying tunnel is not fatal: the launcher restarts it — at most 3 attempts per death, with a backoff that grows per attempt (`tunnelRetryDelayMs`, base 1000 ms × attempt) — logs `Link changed: <url>` and re-prints the join link the same way the initial launch did; if every attempt fails it logs `Tunnel is down ...` and keeps running. A changed origin does **not** carry a guest's old seat (browser storage is per origin). See [HOSTING.md](../docs/HOSTING.md#playing-over-the-internet) for the limits and how to add a provider.

The launcher refuses to start when a port is taken, stops everything on Ctrl+C or a closed terminal (SIGHUP), kills every spawned process if it crashes or the process exits, and exits 1 if a service dies. Its full config
(`ports`, `commands`, `readyTimeoutMs`, `openBrowser`, `log`) and pieces (`Launcher`, `parseLaunchArgs`, `ProcessGroup`, `StaticSite`,
`lanUrls`, `openBrowser`, `DEFAULT_PORTS`, `defaultCommands`) are documented in `packages/launcher/README.md` for tests and custom launchers.

The repo root has no game code. `scripts/game.ts <command> [game] [...args]` runs `games/<game>/<entry>.ts` by convention:
`launch` runs `launch.ts`, `play` runs `terminal/play.ts`, `bots` runs `bots/cli.ts`, `demo` runs `terminal/demo.ts`. The one-shot
commands (`play`, `demo`) run to completion and the dispatcher exits with their exit code; `launch` and `bots` stay up until Ctrl+C. A game is a folder under `games/` with a
`package.json`. It is picked by the first argument when that names a game folder; otherwise the only game is used; with several games
and a terminal it asks (`Pick a game [1-N]:`; empty input or end of input exits 2), and without a terminal it prints the list and exits 2.
`bun run games` lists every game and the commands it has an entry for.
`bun run launch`, `launch:dev`, `launch:host`, `launch:prod`, `launch:bots`, `launch:demo`, `play` and `bots` all go through it:
`bun run launch my-game --demo`, or `bun run scripts/game.ts launch my-game dev --demo`. A missing entry prints
`<game> has no <command> entry (<path>)` and exits 2.

## Bundle size

Each game builds its own client with `vite build`; there is no multi-game bundle. Every game with a client (an `index.html` and a `ui/` directory; headless games are skipped) is measured on every CI run: `bun run check:bundle` rebuilds them and fails when the gzip total of `dist/**/*.{js,css}` exceeds the game's budget in `scripts/bundle-budget.json`, or when the game has no entry. A new game with a client must add its build to `check:bundle` in the root `package.json` and an entry to `scripts/bundle-budget.json` (measure with `bun run scripts/bundleSizeCli.ts <slug>`). `bun run scripts/bundleSizeCli.ts --check` with no game checks all of them. The budget is the measured gzip total rounded up to the next 1 kB (1024 B), plus 10% — currently **130,905 → 131,072 → 144,180 bytes**. When a change legitimately grows the bundle, update `scripts/bundle-budget.json` and the numbers below in the same PR.

Measured with `bun run --cwd games/wit-clash build && bun run scripts/bundleSizeCli.ts wit-clash`:

| File | Raw | Gzip |
|---|---:|---:|
| `assets/index-*.js` | 386,060 B | 118,591 B |
| `assets/index-*.css` | 47,996 B | 12,314 B |
| **Total (JS + CSS)** | **434,056 B** | **130,905 B** |

(Fonts and `index.html` are emitted too but excluded from the budget.) Top modules by pre-minify size, from a one-off `rollup-plugin-visualizer` run:

| Module | Raw | Gzip |
|---|---:|---:|
| `@colyseus/schema/build/index.mjs` | 174,915 B | 36,213 B |
| `zod/v4/core/schemas.js` | 40,120 B | 8,244 B |
| `msgpackr/pack.js` | 34,319 B | 7,691 B |
| `msgpackr/unpack.js` | 32,145 B | 7,404 B |
| `zod/v4/core/json-schema-processors.js` | 23,809 B | 5,419 B |
| `zod/v4/classic/schemas.js` | 23,379 B | 4,258 B |
| `uqr/dist/index.mjs` (QR codes for room links) | 19,394 B | 5,316 B |
| `svelte/src/internal/client/reactivity/batch.js` | 17,282 B | 4,303 B |
| `zod/v4/core/to-json-schema.js` | 15,595 B | 4,386 B |
| `zod/v4/core/util.js` | 15,191 B | 4,402 B |

By package: `@colyseus/schema` 22.5%, `zod` 21.2%, `svelte` 18.2%, wit-clash source 11.1%, `@colyseus/sdk` 8.5%, `msgpackr` 8.4%, framework packages (`game-client`, `game-ui`, `shared`) 7.5%, `uqr` 2.4%. No server-only code reaches the client bundle: `@colyseus/core`, `xstate` and `@openparty/core` are all absent; `@colyseus/schema` is present because the client SDK deserializes schema state (it is a shared wire-format library, not server code).

`@openparty/shared`, `@openparty/game-client` and `@openparty/game-ui` declare `"sideEffects": false` — verified by scanning their sources: no top-level calls, no global writes, no CSS imports; the only initializer expressions are pure object constructions (`new RegExp`, schema objects). For wit-clash this changed nothing (byte-identical output): it uses every exported component, so there was no unused module to drop. The field still lets a future game that imports a subset tree-shake the rest.

Follow-ups for later work (not done here): `@colyseus/schema` is a single 174,915 B module — about 45% of the final JS — and `zod` totals 21.2%; both are candidates for slimming (e.g. dropping zod's JSON-schema processors from the client path).

## Content provenance

Game content (prompts, categories) lives under `games/<slug>/content/`. Every file in that tree, except the manifest itself, is listed in `content/provenance.json`, a map from the path relative to `content/` to either `"original"` or `{ "source": "<where it came from>", "license": "<licence>" }`. `bun run check:conventions` (rule `provenance`) fails on a content file missing from the manifest, an entry with no file, or an entry of another shape. Copied text is a reviewer's call; the manifest makes the author state it.

## Config presets

`@openparty/config` (add it as a devDependency) holds the build and test config so a game's config files are one-liners. It is built to `dist/`; `vite`, `vitest`, `svelte` and `@sveltejs/vite-plugin-svelte` are peer dependencies.

| Subpath | Gives |
|---|---|
| `/vite` | `defineGameViteConfig({ port?, overrides? })`: Svelte plugin, LAN-reachable dev server (default port 5173), the `development` resolve condition only for `vite serve`; `overrides` is merged last |
| `/vitest` | `uiTestConfig(options)` (jsdom + Svelte, default `setupFiles` jest-dom and `@openparty/game-client/test-setup`) and `nodeTestConfig(options)`; options are `{ name, coverage, include?, exclude?, setupFiles?, overrides? }` |
| `/svelte` | `svelteConfig`: `vitePreprocess()` and runes mode |
| `/tsconfig.base.json`, `/tsconfig.game.json` | the shared compiler options, and the game's (bundler resolution, `isolatedModules`, `verbatimModuleSyntax`, test types) |

```ts
// vite.config.ts
import { defineGameViteConfig } from "@openparty/config/vite";
export default defineGameViteConfig();

// vitest.config.ts (UI tests); nodeTestConfig for rules, bots and terminal tests
import { uiTestConfig } from "@openparty/config/vitest";
export default uiTestConfig({ name: "my-game", coverage: ["src/**/*.ts", "ui/**/*.ts"] });

// svelte.config.js
export { svelteConfig as default } from "@openparty/config/svelte";
```

```json
{ "extends": "@openparty/config/tsconfig.game.json", "include": ["src/**/*.ts", "ui/**/*.ts", "ui/**/*.svelte", "tests/**/*.ts"] }
```

`include` defaults to `tests/**/*.test.ts`; `exclude` always adds `dist/**`, `node_modules/**` and `coverage/**`; a given `setupFiles` replaces the UI default. The root `vitest.config.mts` finds `games/*/vitest*.config.ts` by glob, so a new game needs no root edit.

## Helpers

| Import | What |
|---|---|
| `@openparty/shared` | `NAME_MAX_LENGTH`: the cap `SET_NAME` enforces on player names; `MAX_SEATS`: the most playerIds a room's `seats` option may list; `MAX_OPTIONS_JSON_LENGTH`: the cap on serialized options at room creation and in `SET_OPTIONS`; `FRAMEWORK_OPTION_KEYS`: the framework-owned create/join keys, derived from `JoinOptionsSchema` and `RoomOptionsSchema` so it cannot drift from them; `ROOM_CODE_LENGTH` and `ROOM_CODE_ALPHABET`: the shape of a room code; `sanitizeRoomCode(raw)`: uppercases, drops other characters and cuts to the code length (for a code input); `FRAMEWORK_VERSION`: recorded in exported replay bundles |
| `@openparty/client-utils` | `Parsed<T>` (`{ ok: true, value } \| { ok: false, error }`) and `between(value, min, max)` for argument parsing; `waitFor(predicate, what, timeoutMs)` poll loop; `resolveRoomCode(apiBase, code)` (rejects with `RoomCodeError`, `reason` `"not-found"` or `"bad-reply"`); `joinUrl(base, code)` / `tvUrl(base, code)` share links; `claimName(room, playerId, name, timeoutMs?)` (type `SeatRoom`), `apiBaseOf(endpoint, apiPort)` |
| `@openparty/core` | `EmptyPayloadSchema` (the payload of an action with no fields), `playAgainAction()` (host-only return-to-lobby action for a game's own end phase); `shuffle(items, rng)`, `weightedSample(items, count, rng, weightOf)` (a weighted draw without replacement: a weight of 0 is never picked, equal weights deal a uniform shuffle, and there is no default rng), `required(value, what)`; options resolution `resolveGameOptions(definition, raw)` → `{ ok: true, options } | { ok: false, reason: "unexpected" | "invalid" | "too-large" }` (the one room-options contract — no schema means no keys, then the schema parse, then the `MAX_OPTIONS_JSON_LENGTH` cap; Zod text never reaches the result); roster guards: `seatedCount(ctx)` (active and ready seats, counting briefly disconnected ones), `isBelowMinimum(ctx, min)`, `departedIds(ids, ctx)` — they only report; `endIfBelowMinimum(ctx, min, notice)` sets the notice and queues the return to the lobby instead; `RosterLedger` (a private-state ledger: `remember(ctx)`, `nameOf(ctx, id)`, `participantIds`, `rememberedNames`, `drop(id)`, `clear()`); synced per-player entry helpers `ensureMine(ctx, mine, playerId, create)`, `resetMine(ctx, mine)`, `pruneMine(ctx, mine, ids)` |
| `@openparty/core/kits` | Phase kits (`@experimental`). collectResponses: `allResponded(slots, responses, presentIds)` (complete when every present author responded to every slot), `entriesFor(slotId, slots, responses)` (one entry per author, `text` undefined when unanswered); types `Slots`, `Responses`. voteAndTally: `tallyVotes(voterIds, votes)`, `allHaveVoted(voterIds, votes)`, `countVoted(voterIds, votes)`, `eligibleVoters(activeIds, excludedIds)` (an empty exclusion list allows self-vote), `leaders(counts)` → `{ top, ids }` (a tie shows up as `ids.length > 1`). drawPool: `drawPool(items, usedIds, needed)` → `{ items, exhausted }` — the unused items when at least `needed` remain, otherwise all items with their ids cleared from the mutable `usedIds` set. Round modules (see Round modules): `defineRoundModule(module)` (validates the module's local names), `mountRoundModule(module, { prefix, slice, priv, params, onDone })` → host phases to spread into `GameDefinition.phases` (phases become `<prefix>_<Phase>`, actions `<PREFIX>__<ACTION>`; the game-level duplicate-prefix and shadowing checks live in `defineGame`), `roundModuleActionFactory<TSlice, TPriv, TParams>()` (type binding for a module's actions); types `RoundModule`, `RoundModulePhase`, `RoundModuleAction`, `RoundModuleContext`, `RoundModuleActionContext`, `MountRoundModuleOptions`. turnOrder: `createTurnOrder(ids, rng)` (a fresh deterministic shuffle), `nextTurn(order, current, presentIds)` (next present id, wrapping; `undefined` when none is present). teams: `assignTeams(ids, shape, rng, history?)` (deterministic partition into positive-integer sizes summing to the id count; rotates single-seat teams through `history`), `teamTotals(scores, teams)` (one score sum per team, missing ids count as 0). graph: type `Graph` (a record from a node id to its outgoing ids), `reachable(graph, from, steps)` → `{ ends, branches }` (nodes a walk can end on — reached at `steps` edges or a sink — plus each branch point once; each node is walked once per depth, walks through cycles included), `shortestPath(graph, from, to)` (fewest-edge route as a node list, `undefined` when unreachable), `validateGraph(graph, starts)` (all problems in one list: unknown edge endpoints, unknown starts, an empty starts list, nodes no start reaches) |
| `@openparty/server/node` | `startNodeServer({ games, port?, apiPort? })` (a game server and its API in this process; `.stop()`), `serveApi(codes, { port, host? })`: the code API on Node's `http` (the Bun entry serves its own) |
| `@openparty/server/probe` | `ServerProbe` (`isGameServer(port, apiPort, host?)` — `host` defaults to `localhost` and is used for both the TCP check and the code-API fetch; `canConnect(port)`, `answers(url)`), `freePort()`, `closeHttpServer(server)` (resolves when the server already stopped): port probing without Colyseus |
| `@openparty/content` | `loadJsoncDir(dir, schema, { idOf, label, onInvalid?, maxFiles?, maxFileBytes? })`: a folder of commented JSON files (symlinks ignored), validated; bad files throw by default (`onInvalid: "skip"` warns and skips), caps at 256 files / 1 MiB per file; `loadJsoncFile(file, schema, { label, maxFileBytes? })`: one such file with the same messages — a game's single-file content loader; `stripJsonComments` |
| `@openparty/content/filter` | `createTextFilter()`: a `TextFilter` over the English obscenity dataset — `check(text, "off" \| "moderate" \| "strict")` returns `{ ok: true }` or `{ ok: false, reason }`; moderate blocks slurs and profanity, strict adds mild terms; the reason is a fixed per-level string that never names the matched word |
| `@openparty/game-client` | `clientConfig(env?)`: a `main.ts`-ready `resolveEndpoints()` from the `VITE_*` keys of `env` (type `ClientEnv`) plus `readUrlCode(search?)` / `readUrlTvCode(search?)`; lower-level `resolveEndpoints(overrides, pageHost)`, `readCodeParam(search, "code" \| "tv")` |
| `@openparty/game-client/test-setup` | vitest `setupFiles` entry for jsdom: storage shims, SDK on `ws` (repo-internal, raw `.ts`) |
| `@openparty/game-kit` | types: `GameMeta` (`roomName`, `minPlayers`, `maxPlayers`), `ServeOptions` (`games`, `port?`, `apiPort?`), `GameDemoOptions` (the declaration's `demo` field, see All-bot demo run) |

## Security checklist for game authors

The framework validates everything that crosses the wire, but the rules are yours. Eight habits keep a game safe; each example is taken from `games/wit-clash` and cited.

1. **Declare options with a bounded zod schema, and read them only through `ctx.options`.** The host changes options via the built-in `SET_OPTIONS`, which merges the update and re-parses it against your schema — out-of-range values are rejected, not clamped.
   ```ts
   export const WitClashOptionsSchema = z.object({
     totalRounds: z.number().int().min(1).max(10).default(3),
     promptSeconds: z.number().int().min(15).max(600).default(90),
   });
   ```
   (`games/wit-clash/src/options.ts`)

2. **Per-player secrets go in `ctx.priv` or a `.view()` field — never a plain synced field.** Plain fields are broadcast to every client; `.view()` entries reach only the players you reveal them to, and the room re-applies views on reconnect, so hide before you delete.
   ```ts
   const created = new PlayerPrivate();
   this.ctx.state.mine.set(playerId, created);
   this.ctx.showTo(playerId, created);
   // ... later, in pruneDeparted:
   this.ctx.hideFrom(playerId, entry);
   state.mine.delete(playerId);
   ```
   (`games/wit-clash/src/round.ts`, `mineOf` and `pruneDeparted`; see also `packages/server/README.md`, Private views)

3. **Every action has a payload schema with length and range limits; handlers use the parsed `ctx.payload`, never the raw message.** A message that fails validation is rejected before your handler runs.
   ```ts
   export const SubmitAnswerSchema = z.object({
     matchupId: z.string().min(1).max(64),
     answer: z.string().trim().min(1).max(ANSWER_MAX_LENGTH),
   });
   // in the handler:
   const { matchupId, answer } = ctx.payload;
   ```
   (`games/wit-clash/src/actions.ts`, `games/wit-clash/src/phases/answering.ts`)

4. **Do not mutate `payload` or shared state objects you did not create — copy first.** Synced entries are shared with every other code path, so pass copies into helpers and keep your scratch edits private.
   ```ts
   const options = [...ctx.state.categoryOptions].map((o) => ({ id: o.id, votes: o.votes }));
   const winner = resolveCategoryVote(options, ctx.rng);
   ```
   (`games/wit-clash/src/phases/CategorySelection.ts`, `resolve`)

5. **Use `ctx.rng()` and `ctx.newId()` in rule code — never `Math.random()` or `crypto.randomUUID()`.** The room RNG is seeded per room and id counters are logged, so replays reproduce your shuffles and ids exactly (Determinism contract).
   ```ts
   answer.id = ctx.newId();
   // ...
   const winner = resolveCategoryVote(options, ctx.rng);
   ```
   (`games/wit-clash/src/phases/Prompting.ts`, `games/wit-clash/src/phases/CategorySelection.ts`)

6. **Treat every player-typed string (names, answers) as untrusted: render with Svelte text interpolation, never `{@html}`; cap its length; do not log it.** Text interpolation escapes automatically — no screen in this repo uses `{@html}` for player content.
   ```svelte
   <figcaption class="best-prompt">{best.promptText}</figcaption>
   <blockquote class="best-text">{best.text}</blockquote>
   <span class="best-author">{`by ${best.authorName}${best.isMine ? " (you)" : ""}`}</span>
   ```
   (`games/wit-clash/ui/screens/Results.svelte`; caps: `NAME_MAX_LENGTH`, `ANSWER_MAX_LENGTH`)

7. **Check the sender.** Every handler verifies the acting player may do this in this phase, and rejects with a client-safe message. The host-only built-ins are `START_GAME`, `KICK_PLAYER`, `SET_OPTIONS` and `END_GAME`; everything else is yours to gate.
   ```ts
   const assigned = ctx.priv.assignments.get(ctx.playerId);
   if (!assigned?.includes(matchupId)) {
     ctx.reject(ErrorCode.NOT_ALLOWED, "That prompt was not assigned to you");
     return;
   }
   ```
   (`games/wit-clash/src/phases/answering.ts`)

8. **Know the limits.** `playerId` is the only seat credential: a client can send any action, but the server acts on `ctx.playerId`, which it assigned itself. `RateLimiter` throttles `ACTION` and `SET_NAME` per player and spectator actions per join `playerId`, but nothing caps how many connections or rooms one address opens; the limits and what is out of scope are in [the threat model](../security/threat-model.md).
   ```ts
   const drafts = ctx.priv.drafts.get(ctx.playerId) ?? new Map<string, string>();
   ctx.priv.drafts.set(ctx.playerId, drafts.set(matchupId, answer));
   ```
   (`games/wit-clash/src/phases/answering.ts`; caps in `packages/shared/src/limits.ts`)
