# @openparty/game-client

Svelte 5 SDK: connect to a game, manage state, send actions. No game-specific code.

Ships source (`.ts`/`.svelte.ts`); consumers need the Svelte plugin — Vite with `@sveltejs/vite-plugin-svelte`, or the vitest preset that aliases to source.

| Import | What |
|---|---|
| `@openparty/game-client` | `GameConnectionManager<TState>`: connect, sync, send actions; `Countdown`, `isUrgent(secondsLeft)`, `ServerClock`, `FeedbackBus`, `clientConfig(env?)`, `resolveEndpoints`, `readCodeParam`, `readUrlCode(search?)`, `readUrlTvCode(search?)`; `ClientStrings`, `defaultClientStrings` for the manager's `strings` option; types `GameConnectionOptions` (server endpoints, room name and storage namespace), `ConnectionStatus`, `FeedbackEvent` (any bus event, discriminated by `type`), `ClientEnv` (the `VITE_*` build-env keys) |
| `@openparty/game-client/testing` | `StubRoom`, `connectedClient`, `fakeFetch` for UI tests without a server |
| `@openparty/game-client/test-setup` | jsdom setup (shims storage, fixes WebSocket for the SDK) |

## Create the manager

One manager per app. `storagePrefix` namespaces the browser storage; `rootSchema` is your state class (import it from a browser-safe `state.ts`).

```ts
import { GameConnectionManager, clientConfig } from "@openparty/game-client";

const { resolveEndpoints } = clientConfig(import.meta.env);
const { endpoint, apiPort, apiBase } = resolveEndpoints(); // page host + ports, or the VITE_* overrides
export const manager = new GameConnectionManager<ButtonState>({
  endpoint,
  roomName: "button",        // as registered on the server
  apiPort,
  ...(apiBase === undefined ? {} : { apiBase }),
  storagePrefix: "button",
  rootSchema: ButtonState,
  // reconnectTimeoutMs: 15000, // optional: give up on a dropped connection after this long (default 15000 ms)
});
void manager.resume();       // page load: stored token, then stored room code
```

`clientConfig(env = {})` is the client half of a game's `main.ts`: it returns a `resolveEndpoints()` that reads the `VITE_*` overrides of `env` (the `ClientEnv` keys `VITE_SERVER_HOST`, `VITE_GAME_PORT`, `VITE_API_PORT`, `VITE_SERVER_ENDPOINT`, `VITE_API_BASE`, `VITE_SAME_ORIGIN`; other env keys are ignored) against the page's own host and protocol, plus `readUrlCode(search?)` and `readUrlTvCode(search?)` for share links. Pass `import.meta.env`; its typing stays at the call site.

With `VITE_SAME_ORIGIN` set, the page's own origin is the whole configuration: the client-derived `endpoint` and `apiBase` are both `window.location.origin` verbatim, and `apiPort` is the origin's numeric port (the protocol's default, 80 or 443, when the origin has none) — the origin serves the client, the code API and the game server. It wins over every other override and exists for single-origin hosting (`launch:prod`): a tunnel or shared LAN address exposes one port, and the page computes everything from its own address.

The lower-level `resolveEndpoints(overrides, pageHost, pageProtocol?)` takes string overrides `{ host?, gamePort?, apiPort?, endpoint?, apiBase?, origin? }` and an optional page protocol (`window.location.protocol`, default `"http:"`): a phone on `http://192.168.1.50:5173` talks to `192.168.1.50:2567` — and an HTTPS page gets `https://…` instead of a mixed-content `http://…`. An `origin` override (a bare origin such as `https://example.com`) makes `endpoint` and `apiBase` both that origin verbatim, and `apiPort` the origin's numeric port (protocol default 80 or 443 when absent) — unused with `apiBase`, and it wins over every other override. An `endpoint` override is returned verbatim (for example `wss://your-origin/game` behind a reverse proxy); an `apiBase` override is returned verbatim, and the manager prefers it over `apiPort`: it calls `<apiBase>/api/resolve-code` with no port appended. See [HOSTING.md](../../docs/HOSTING.md#behind-https-and-a-reverse-proxy).

Every client-owned message is replaceable through the `strings` option: pass a partial `ClientStrings` table (defaults in `defaultClientStrings`) — the room-code validation text, the `NOT_CONNECTED`, `INVALID_ACTION`, `BAD_REPLY`, `CONNECTION_LOST`, `ROOM_NOT_FOUND` errors, and the two state-sync rejection messages (`syncDisconnected`, `syncTimedOut`). `strings.errors[code]` overrides the text of any code that lands in `lastServerError`; the server's own `message` is used only as a fallback when the table has no entry for the code.

## Join a room

```ts
await manager.create();                  // new room, you are the host; optional create options
await manager.join("ABCD");              // by room code; throws with the server's reason
await manager.join("ABCD", { joinData: { invite: "X" } }); // bounded data for the game's canJoin hook
await manager.joinAsSpectator("ABCD");   // TV display, no seat
manager.setName("Ada");                  // readies the seat
await manager.leave();                   // forgets the room
```

`join` options (`JoinOptions`): `name`, `spectator`, and `joinData` (string/number/boolean values; at most 8 keys, keys up to 32 characters, strings up to 256). `joinData` is sent once per join and never stored or logged by the manager.

```ts
import { readUrlCode, readUrlTvCode } from "@openparty/game-client";

readUrlCode(); // "ABCD" from ?code=abcd, else undefined
readUrlTvCode(); // "ABCD" from ?tv=abcd for a TV display, else undefined
```

The lower-level `readCodeParam(search, param)` reads any query param and validates it as a room code.

## Read state reactively

`status` (`"idle" | "connecting" | "connected" | "reconnecting" | "disconnected"`), `state`, `playerId`, `roomCode`, `isHost`, `isSpectator` and `me()` are reactive: reading them in `$derived`, `$effect` or a template re-runs on every patch.

A dropped connection flips `status` to `"reconnecting"`; if it restores, `status` returns to `"connected"` and the session survives. A drop that outlasts `reconnectTimeoutMs` (default 15000 ms) declares the connection lost: `status` becomes `"disconnected"`, `lastServerError` carries the fixed `CONNECTION_LOST` text and the room is detached — the stored session is kept, so a later `resume()` can reclaim the seat (the server may still hold it).

```svelte
<script lang="ts">
  import { manager } from "./manager.js";

  const winner = $derived(manager.state?.winner ?? "");
  const isMe = $derived(manager.me()?.id === winner);
</script>

<p>{manager.status === "reconnecting" ? "Reconnecting..." : winner}</p>
```

Do not `$derived` a schema instance itself (`state.items[i]`): Colyseus mutates it in place, so readers never re-run. Derive primitives or fresh snapshots instead.

## Send actions

`sendAction` resolves with an `ActionResult` and never throws; local failures come back as `{ ok: false, error }` with code `NOT_CONNECTED`, `CONNECTION_LOST` or `BAD_REPLY` (the exception goes to the `logger` option, default `console.warn`). Rejections also land in `lastServerError` for a toast, and so does a failed `join`/`create` (`ROOM_NOT_FOUND` for an unknown code, `BAD_REPLY`, else `CONNECTION_LOST`; the exception goes to `logger` and the promise still rejects), and so do refused joins or closes that carry a known close code (4400-4406, 4409, 4500); every message there is a fixed string from `CLIENT_MESSAGES`/`CLOSE_CODES` or the server's own payload — never raw exception text; the manager's own strings are replaceable through the `strings` option (above).

```ts
const result = await manager.sendAction("PRESS");
if (!result.ok) console.warn(result.error.message);

manager.lastServerError; // { code, message, action? } | undefined
manager.dismissError();
manager.onMessage("FIRST", (payload) => { /* pushed by ctx.send; returns an unsubscribe */ });
```

`GameConnectionManager` takes an optional second type argument, `TEvents`: a map of message names to payload types. With it, `onMessage` only accepts declared names and hands the callback a typed payload; without it (the default), any name is accepted with an `unknown` payload.

```ts
const manager = new GameConnectionManager<MyState, { TURN: { id: string } }>();
manager.onMessage("TURN", (turn) => turn.id); // typed; other names are a compile error
```

## Export the replay

`exportReplay()` is the client route to the host-only `EXPORT_REPLAY` request (#19's server child). It resolves with an `ExportReplayResponse` from `@openparty/shared`: the room's replay bundle for the host, or a refusal — the server's well-formed refusal (for example `UNAUTHORIZED` for a non-host) is passed through and remembered in `lastServerError`, while a malformed reply becomes a fixed `BAD_REPLY`. A request that cannot be sent or answered fails locally with `NOT_CONNECTED` (no room) or `CONNECTION_LOST` (the exception goes to the `logger` option, default `console.warn`).

```ts
const response = await manager.exportReplay(); // host: the bundle; non-host: { ok: false, error }
if (response.ok === false) console.warn(manager.lastServerError?.message);
```

## Show the phase clock

`countdown()` counts down to `state.phaseEndsAt`, corrected for client clock skew. While the host has paused the room (`state.pausedAt > 0`) it clamps the clock to that instant, so the countdown freezes and never expires mid-pause; on resume the server shifts `phaseEndsAt` by the paused time and the countdown continues from where it stopped. It ticks only while something reads it inside a Svelte effect and stops when the last reader goes away — no cleanup needed.

```ts
const clock = manager.countdown();
clock.secondsLeft; clock.isUrgent; clock.isExpired; // reactive
```

The urgent rule itself is exported as `isUrgent(secondsLeft)`: more than 0 and at most 10 seconds left, so an expired timer (0) is not urgent. `Countdown.isUrgent`, the manager's `urgent` feedback event and the game-ui `Timer` component all use it, so the threshold is defined once. The `urgent` feedback keeps observing the server clock while the room is paused (the offset stays fresh for the resume) but fires nothing until `pausedAt` clears — a frozen deadline must not cross the urgent window in wall time.

### Server clock

`manager.clock` is a `ServerClock`: an estimate of the server's current time from `state.serverNow`. Each new reading anchors the offset, counting half the round-trip time as the one-way delay of that reading; the RTT comes from `RoomLike.ping` on join and, while the clock is read, every 30 seconds. `now()` returns the estimate in ms — local time before the first reading and never below the previous call — and `isSynced` tells you whether a reading has arrived. `countdown()` and the urgency feedback use the same anchoring, so a game can drive smooth motion from `clock.now()` instead of `Date.now()`:

```ts
import { Tween } from "@openparty/game-ui";

const position = new Tween({ from: { x: 0, y: 0 }, to: { x: 10, y: 10 }, startedAt, durationMs: 400 }, manager.clock);
position.position; // reactive
```

A custom `RoomLike` implements `ping(callback: (ms: number) => void)`; `StubRoom` answers with its `pingRttMs`.

## Sound and animation feedback

`manager.feedback` is a typed event stream for attaching sound or animation, without the framework shipping assets. Every event carries a `reducedMotion` flag (read live from `prefers-reduced-motion`) so a game can choose quiet or subtle feedback:

- `{ type: "phase", from, to }` — when `state.phase` changes; the first phase observed after connecting (or after the first listener subscribes) is the silent baseline.
- `{ type: "urgent" }` — once per phase, when the countdown enters its last ten seconds.
- `{ type: "message", name, payload }` — a server broadcast for a name registered with `onMessage`.

```ts
manager.feedback.on("phase", (event) => {
  if (!event.reducedMotion) playWhoosh(event.to);
});
manager.feedback.on("urgent", () => tickSound());
const off = manager.feedback.on("message", (event) => chime(event.name)); // returns an unsubscribe
```

The manager runs its state watchers (phase observation and the urgency timer) only while at least one `phase` or `urgent` listener exists: they start on the first subscription, stop when the last one leaves, and a late subscriber's first observed phase becomes its silent baseline. `hasListeners(type)` reports whether a kind has subscribers; `onChange(callback)` (returns an unsubscribe) fires on every subscriber-count change — that is how the manager keeps the watchers in step.

`matchMedia` is injectable through the `matchMedia` option for tests; it defaults to `window.matchMedia`.

## Test UI without a server

`connectedClient` builds a manager attached to a `StubRoom` around a real state object (`setup(state)` fills it first). Mutate the state, then `patch()` as Colyseus would. Add `"@openparty/game-client/test-setup"` to the vitest `setupFiles` (the `@openparty/config` UI preset does).

```ts
import { addSeat, connectedClient } from "@openparty/game-client/testing";

const c = connectedClient({
  stateClass: ButtonState,
  seat: { role: "host", name: "Ann" },
  phase: "Round",
});
addSeat(c.state, "other");
c.state.winner = "other";
c.patch();
await c.manager.sendAction("PRESS");
c.room.requests; // what the UI sent
```

`connectedClient(options)` takes `ConnectedClientOptions` and returns a `ConnectedClient` (manager, state, stub room and own seat); `addSeat` takes a `SeatConfig` (overrides for the seat, unset fields take the defaults). `fakeFetch({ roomId })` stands in for the code API and returns a recording `FetchStub`; `StubRoom` also has `push`, `dropConnection`, `reconnected` and `closed`.

Depends on: `@openparty/client-utils`, `@openparty/shared`, `@colyseus/sdk`, `svelte`

Guide: [docs/framework/README.md#client-sdk](../../docs/framework/README.md#client-sdk)
