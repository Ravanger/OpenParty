# Security Threat Model

What the framework does and does not protect, for game authors and maintainers. Every `Today` entry was verified against the code at the milestone that last touched it (M8 · Security); paths are relative to the repo root.

## Scope and assumptions

- One server process hosts every room of one or more games; there is no cluster, no persistence layer and no account system.
- The setting is party play on a LAN or over the internet: players are ephemeral, identities are self-chosen per session, and the host is a trusted human at the table — not an authenticated service principal.
- The framework's job is to keep **one client from reading or controlling what belongs to another** inside a room, and to keep the process alive under hostile input. It does not provide authentication, transport encryption, audit trails or abuse observability beyond the structured log lines listed under *Denial of service*.
- Transport encryption (TLS) is out of scope for the framework; put a terminating proxy in front when playing over the internet (see [../HOSTING.md](../HOSTING.md)).
- A compromised server process is game over: everything below assumes the process and its memory are trustworthy.

## Assets

| Asset | Why it matters |
|---|---|
| **Private state** | Per-player entries (`.view()`), `ctx.priv`, replay logs — other clients must never see them. |
| **Seat ownership** | Who controls a seat; strangers must not take over a seat or re-enter after a kick. |
| **Room control** | Host-only operations (start, options, kick, end, export) and the room's roster. |
| **Server availability** | The single process keeps serving all rooms under malformed input and floods. |

## Trust boundaries

| Boundary | What crosses it | Stance |
|---|---|---|
| Client → room (WebSocket) | Join options, `ACTION` envelopes, `SET_NAME`, `EXPORT_REPLAY` | Adversarial. Every byte is schema-validated before it reaches game code; rejections are fixed client-safe messages. |
| Client → HTTP API (`/api/resolve-code`) | Room code lookups | Adversarial origin and address. CORS allow-list (loopback by default) plus a per-address token bucket. |
| Game → framework | `defineGame` definitions, phase hooks, action handlers, `publicFields` declarations | Trusted author. The framework enforces the boundaries the game *declares* (e.g. which state fields are public) and refuses to boot on violations. |
| Content files → server | JSON/JSONC data files loaded at startup | Trusted deployer. Parsed and validated against a caller-supplied schema (`@openparty/content`). |

## Player ids

**Threat.** `playerId` is a client-generated string sent in the join options; the server has no independent identity source, so a client can choose any unused id or present someone else's.

**Abuse case.** Mallory joins with Alice's `playerId` to take over her seat, or sends an `Object.prototype` key (`__proto__`) as the id to pollute server-side lookups.

**Today.**
- Shape is validated by `PlayerIdSchema` — 8–64 of `A-Za-z0-9_-`, and `Object.prototype` keys are rejected explicitly (`PlayerIdSchema` in `packages/shared/src/protocol.ts`; tests in `packages/shared/tests/protocol.test.ts`).
- Presenting an existing `playerId` no longer takes over the seat: since M8 a matching seat secret is required (see *Seat takeover and reconnect*). Choosing an **unused** id is by design — there are no accounts.

**Expectation for game authors.** Key state, scores and private maps by `playerId` within a session; never treat it as a stable cross-session identity or as authenticated.

**Status.** `accepted: no account system; the id is a session-scoped label, and takeover additionally requires the seat secret.`

## Seat takeover and reconnect

**Threat.** Taking over another player's seat, or re-entering after being kicked.

**Abuse case (pre-M8).** Present an existing `playerId` on join: the old code called `reconnected(existing, client)` unconditionally, so the id alone was the credential. **Post-M8 abuse attempt:** present Alice's `playerId` without her secret — refused with close 4406 (`SEAT_TAKEN`); present it *with* a stolen secret — succeeds (see residual risk).

**Today.**
- Plainly: **before M8, `playerId` was the only credential for a seat. Today, reclaiming or taking over a seat requires presenting both its `playerId` and that seat's secret**; a new seat must also carry one.
- The secret is 72 random characters (two joined UUIDs) generated client-side per session, persisted in browser localStorage (`JoinOptionsSchema.seatSecret` in `packages/shared/src/protocol.ts`).
- The server stores only `sha256(seatSecret)` per seat (`SeatRegistry.seatSecrets` in `packages/server/src/rooms/SeatRegistry.ts`, stored from `GameRoom.onJoin`) and compares digests with `timingSafeEqual`; a wrong or missing secret on an existing seat closes with `SEAT_TAKEN` (4406), a secretless first join is refused the same way, and a matching secret takes over — the old session is closed with 4409 (`GameRoom.onJoin`; the takeover close is `CLOSE_CODES.SEAT_TAKEN_OVER`).
- Kicked players are remembered by `playerId` **and** by their secret's hash, so a regenerated id cannot rejoin either way (close 4403, `KICKED_REJOIN`; `SeatRegistry.kicked` and `SeatRegistry.kickedSecretHashes` in `packages/server/src/rooms/SeatRegistry.ts`, checked in `GameRoom.onJoin`, recorded via `forgetSecret` from `GameRoom.dropSeat`).
- Token reconnects inside the `reconnectMs` window (`reconnectMs`, default `DEFAULT_RECONNECT_MS` in `packages/server/src/createGameServer.ts`) go through Colyseus's `allowReconnection` (`GameRoom.onDrop`) and need no secret.
- Tests: the `seat secret` describe in `packages/server/tests/GameRoom.reconnect.test.ts` (hijack refused, secretless joins refused, takeover closes the old session, kicked-by-hash refused).

**Expectation for game authors.** Treat a seat as owned by whoever holds its secret; nothing you write changes that. Do not build cross-session identity on `playerId`.

**Status.** `mitigated` (id-alone takeover closed); residual risk `accepted: the secret lives client-side, so anyone with access to that browser profile can take the seat — no server-side revocation exists beyond a kick, which is remembered.`

## Room codes

**Threat.** Guessing or enumerating room codes to discover and join other people's rooms.

**Abuse case.** Loop `GET /api/resolve-code?code=AAAA … ZZZZ` against the API to map every live room (4 letters over a 26-letter alphabet = 456,976 candidates).

**Today.**
- Codes are drawn from a CSPRNG: `RoomCodeService`'s `randomIndex` defaults to `node:crypto`'s `randomInt` (`packages/server/src/services/RoomCodeService.ts`); the alphabet is `ROOM_CODE_ALPHABET` and the length is `ROOM_CODE_LENGTH` (default 4) in `packages/shared/src/limits.ts`. Distribution is pinned by `packages/server/tests/RoomCodeService.test.ts` (5,000 codes within expected per-letter bounds).
- The length is configurable: `createGameServer`'s `roomCodeLength` option (a whole number from 4 to `ROOM_CODE_MAX_LENGTH`, 8 — `packages/server/src/createGameServer.ts`), applied to a freshly created `RoomCodeService` (an explicitly passed service keeps its own length). `RoomCodeSchema` accepts the range; `sanitizeRoomCode` cuts to the max; LAN stays 4 letters, online deployments raise it (online default 6 ≈ 3.1e8 codes).
- The endpoint is throttled per remote address with a token bucket (default 1/s, burst 10 — `DEFAULT_RESOLVE_CODE_BUCKET` in `packages/server/src/createGameServer.ts`); refusals answer `429` with `Retry-After` (`createApiHandler` in `packages/server/src/api/createApiHandler.ts`; tests in `createApiHandler.test.ts`).
- CORS headers go out only for allowed origins — loopback by default (`DEFAULT_ALLOWED_ORIGINS` and `ApiHandlerOptions.allowedOrigins` in `createApiHandler.ts`) — and the API binds to loopback unless host mode is chosen (`startNodeServer` in `packages/server/src/node.ts`, default host `127.0.0.1`). An online server sets `ALLOWED_ORIGINS` to the public origin only.
- Codes are in-memory per process; nothing persists or crosses processes.

**Expectation for game authors.** Share codes over a channel your players trust; a code grants *joining as a new player*, never control of an existing seat (that needs the seat secret).

**Status.** `mitigated` (CSPRNG + per-address throttle make full enumeration impractical: after the 10-request burst, one lookup per second ≈ days for the 4-letter space — and ~a year for the online 6-letter default); residual risk `accepted: a non-browser client on the same host is not bound by CORS and can spend its bucket at the throttled rate.`

## Private state and StateView

**Threat.** Per-player data (hands, secrets, private scores) leaking to other clients or spectators.

**Abuse case.** A client inspects its synced state for another player's `.view()` entries — or a game author forgets to mark a field private and it syncs to everyone — or a spectator joins under an already-seated `playerId` and, while that seat has no live connection (the drop/reconnect window), receives the seat's private `ctx.send` messages.

**Today.**
- Each connection gets its own `StateView` at join (`GameRoom.onJoin` and `GameRoom.views` in `packages/server/src/rooms/GameRoom.ts`); the game shows/hides entries per player with `ctx.showTo`/`hideFrom`. Spectators start with an empty view.
- A spectator can never hold a seated id: such a join closes with `SEAT_TAKEN` (both while the seat is connected and in its drop window), and seating a player evicts any spectator already holding that id with the same code — so the host's private send (`clientFor ?? spectatorClientFor`) resolves only to the seat's own connection.
- The boundary is enforced **mechanically at boot**: every field of a state class must be `.view()`, allow-listed in the game's `publicFields`, or a `BaseGameState` field — otherwise `assertSyncedFields` throws and the server refuses to start (`assertSyncedFields` in `packages/shared/src/schema/syncedFields.ts`, called from `createGameServer`; tests in `packages/shared/tests/syncedFields.test.ts`).
- Tests proving isolation end to end: `packages/server/tests/security.isolation.test.ts` (a spectator and another player hold no `.view()` entries, before and after a drop + fresh-session rejoin; the rejoiner gets exactly its own entry back). The seated-id refusal and eviction are pinned there too, with the audience-side behaviour in `GameRoom.audience.test.ts`.

**Expectation for game authors.** Declare every field other clients may see in `publicFields`; anything else must be `.view()`. The server will not boot otherwise — that is the point.

**Status.** `mitigated`.

## Room options and join options

**Threat.** A client injecting hostile room/join options (prototype pollution, oversized or malformed payloads) or speaking a different protocol version to desync the wire.

**Abuse case.** Create a room with `options` carrying an `__proto__` key or a multi-megabyte JSON blob; join with a stale `protocolVersion` so client and server disagree about message shapes.

**Today.**
- Create options are parsed against `RoomOptionsSchema` (`RoomOptionsSchema` in `packages/shared/src/protocol.ts`) — unknown framework keys are filtered before game options are validated (`GameRoom.onCreate`); the serialized length is capped by `MAX_OPTIONS_JSON_LENGTH` (4 KiB, `packages/shared/src/limits.ts`). Failures close with `INVALID_OPTIONS`.
- Join options are parsed against `JoinOptionsSchema` (`JoinOptionsSchema` in `protocol.ts`); anything non-conforming gets the server's own refusal, not an exception.
- The protocol version is enforced at both create and join: a mismatch closes with `VERSION_MISMATCH` — a close, not a negotiation (`GameRoom.onCreate` and `GameRoom.onJoin`; constant `PROTOCOL_VERSION` in `protocol.ts`).
- Tests: `packages/server/tests/GameRoom.options.test.ts`, `GameRoom.join.test.ts`, `packages/shared/tests/protocol.test.ts`.

**Expectation for game authors.** Declare your option fields with defaults and ranges in one Zod schema; the framework parses, validates and re-publishes it — do not read raw create options yourself.

**Status.** `mitigated`.

## User-generated content

**Threat.** Player names and free-text answers carrying profanity or markup; cross-site scripting in game UIs.

**Abuse case.** A player sets the name `<img src=x onerror=…>` (names are capped at 20 characters, which shortens but does not eliminate payloads) or types a script tag into a free-text answer that the UI renders.

**Today.**
- Names: `SetNameSchema` trims and enforces 1–`NAME_MAX_LENGTH` (20) code points with no control, format or separator characters and at least one visible character — invisible-only names (zero-width spaces) and bidi overrides (U+202E) are refused (`SetNameSchema` in `packages/shared/src/protocol.ts`, `NAME_MAX_LENGTH` in `packages/shared/src/limits.ts`); duplicate names are refused (`NAME_TAKEN`), a taken join-time name is dropped.
- Optional profanity filtering: a `TextFilter` from `@openparty/content` wired into `createGameServer`; names are checked at join (close 4405) and on `SET_NAME`, and action text fields via `textFilterMiddleware` (`packages/core/src/middleware.ts`) at the game's `filterLevel` (`off`/`moderate`/`strict`, default `off`). Filtered rejections are recorded **without** the offending text (`redactPayload`; `packages/core/src/actionLog.ts`). Tests: `packages/server/tests/GameRoom.filter.test.ts`.
- The framework does not sanitize HTML. Svelte escapes text interpolation by default; rendering user content with `@html` would be an unsanitized XSS hole and is the game's responsibility.

**Expectation for game authors.** Never render user content through `@html`; set a `filterLevel` appropriate to your audience (a kids' party table wants `strict`); treat names as display-only labels, never as identifiers beyond `playerId`.

**Status.** `mitigated` (input shape + optional filter) with `accepted: HTML safety is the game UI's job via Svelte's default escaping — the framework neither renders content nor adds a sanitizer.`

## Replay and action logs

**Threat.** The log records every accepted action payload (and names); it is a quasi-private record of everything said in the room, and replay re-executes it.

**Abuse case.** A non-host sends `EXPORT_REPLAY` to exfiltrate other players' answers; or a hand-edited/malicious log is fed to `replayLog` with hostile entries.

**Today.**
- The log lives server-side only: `actionLogMiddleware` appends into a module-level store keyed by `ctx.priv` (`logs` and `actionLogMiddleware` in `packages/core/src/actionLog.ts`) — it is never part of synced state.
- Export is host-only: `EXPORT_REPLAY` from anyone else gets an `UNAUTHORIZED` refusal (`GameRoom.exportReplay` in `packages/server/src/rooms/GameRoom.ts`); the answer is a hashed bundle whose integrity can be checked by viewers.
- Export is rate-limited per host seat (default one per 5 s, burst 1 — `DEFAULT_EXPORT_REPLAY_BUCKET` in `createGameServer.ts`, bucket `exportReplay` in `packages/server/src/RateLimiter.ts`; test in `GameRoom.rateLimit.test.ts`): a faster call gets the fixed `RATE_LIMITED` refusal instead of another full bundle build, and non-hosts are refused before spending any budget.
- The room's memory stays bounded: it records a snapshot at each transition only while it keeps an action log (a bundle needs both halves), and keeps at most `maxReplayTransitions` (default 5,000 — `DEFAULT_MAX_REPLAY_TRANSITIONS` in `createGameServer.ts`); once the log outgrows the bound the export answers the fixed refusal instead of shipping a truncated bundle (`notifyTransition` in `GameRoom.ts`; tests in `GameRoom.replay.test.ts`).
- Rejected text can be kept out of the log entirely (`redactPayload`, used by the text filter; `packages/core/src/actionLog.ts`).
- Replay input is validated up front against the strict `ActionLogSchema`; malformed logs throw named `replayLog:` errors before anything runs (`replayLog` in `packages/core/src/replay/replay.ts`), and a 500-iteration seeded fuzz pins that property (`packages/core/tests/security.fuzz.test.ts`).

**Expectation for game authors.** Assume the **host** can read every payload ever sent in their room — declare `textFields` for anything sensitive so it can be filtered and redacted, and say so in your game's rules.

**Status.** `mitigated` (access: host-only export, server-side storage, strict replay validation) with `accepted: the host seeing everything is by design — they run the game.`

## Host privileges

**Threat.** A non-host performing host operations; a removed player returning and acting again.

**Abuse case.** Player 2 sends `KICK_PLAYER`, `END_GAME` or `SET_OPTIONS`; or a kicked player rejoins with a fresh id and tries to act as if they were still seated.

**Today.**
- The built-ins are host-only: `KICK_PLAYER` and `END_GAME` in every phase (`packages/core/src/runtime/lobby.ts`), `START_GAME` and `SET_OPTIONS` in the Lobby (same file); the role check rejects non-hosts with `UNAUTHORIZED` before any handler runs (`DispatchPipeline.run` in `packages/core/src/runtime/DispatchPipeline.ts`).
- Kicked players cannot rejoin by id **or** by secret hash (see *Seat takeover and reconnect*).
- If the host leaves, the role moves to the next connected seat (`GameRuntime.migrateHost` and the `hostMigration` policy in `packages/core/src/runtime/GameRuntime.ts`), so a room is never left without someone who can start, kick or end.
- Tests: `packages/server/tests/security.hostile-input.test.ts` (non-host `KICK_PLAYER`/`RESET` refused with state byte-identical afterwards; wrong-phase `WRONG_PHASE`).

**Expectation for game authors.** Gate host-ish UI on `role === "host"`; the server rejects the action regardless, so a race between two clients cannot double-execute it.

**Status.** `mitigated`.

## Denial of service

**Threat.** One client — or many — exhausting the single process with floods, oversized input or room spam.

**Abuse case.** A client fires actions faster than the game can handle; a 10 MiB WebSocket frame lands on the socket; an off-LAN script opens rooms until memory runs out.

**Today.**
- Per-player token buckets throttle `ACTION` (default 10/s, burst 20) and `SET_NAME` (2/2); refusals are dropped **before** dispatch, so they never reach game code or the log (`GameRoom.limited`, called from the `ACTION` handler and `GameRoom.setName`; bucket in `packages/server/src/RateLimiter.ts`; defaults in `createGameServer.ts`; tests in `GameRoom.rateLimit.test.ts` and `RateLimiter.test.ts`). Spectator actions have a per-connection bucket (`GameRoom.actAudience`). A host's `EXPORT_REPLAY` — the one message whose handler rebuilds and hashes the whole bundle — has its own bucket (default one per 5 s, burst 1), so a loop of exports cannot burn the process (`GameRoom.limited`, called from the `EXPORT_REPLAY` handler; tests in `GameRoom.rateLimit.test.ts`).
- WebSocket frames above `maxPayloadBytes` (default 4 KiB) close only that connection with code 1009, leaving the room untouched (`maxPayloadBytes` in `packages/server/src/createGameServer.ts`; test in `createGameServer.test.ts`).
- Hostile envelopes are rejected cheaply at the protocol edge: at most 32 keys (`MAX_ENVELOPE_KEYS` in `packages/shared/src/limits.ts`, enforced by `ActionEnvelopeSchema` in `packages/shared/src/protocol.ts`) and a strict action-name pattern (same schema, checked first in `DispatchPipeline.run`; pinned by `security.hostile-input.test.ts` and the fuzz in `packages/core/tests/security.fuzz.test.ts`).
- Room flood is capped: `maxRooms` (default 100) refuses new rooms with close 4429 and `maxRoomsPerAddress` (default 5) refuses a creator past the cap with close 4427 (`maxRooms` and `maxRoomsPerAddress` in `createGameServer.ts`, checked in `GameRoom.onCreate`; tests in `GameRoom.limits.test.ts` and `addressLimits.test.ts`); each room admits at most `maxPlayers + audienceSlots` connections (`audienceSlots`, default 32); empty rooms are disposed after `emptyRoomGraceMs` (default `DEFAULT_EMPTY_ROOM_GRACE_MS` in `createGameServer.ts`).
- Connections are throttled per address: each WebSocket handshake takes one token from the `join` bucket (default 2/s, burst 30 — `DEFAULT_JOIN_BUCKET` in `packages/server/src/RateLimiter.ts`) through the transport's `beforeUpgrade` hook (`packages/server/src/joinThrottle.ts`; the default transport gets the hook automatically — a caller-supplied `transport` must pass `beforeUpgrade` itself, see `bun.ts`); refusals answer a fixed `429` with a fixed body. A reconnect consumes a token too — this is a connect-rate limit, not a seat-count limit.
- The code API is throttled per address (see *Room codes*).

**Expectation for game authors.** Keep phase hooks and handlers fast and allocation-light — a pathological hook blocks the process's event loop, and no framework cap can save you from your own code. A hook that throws returns the room to the Lobby via `onError`; it does not take the process down.

**Status.** `mitigated` for per-client floods, oversized frames and room spam; what remains is listed under *Open findings*. The structured logger (`jsonLineLogger` from `@openparty/server`; `GameRoom.logLine`) records `room.created`, `player.joined`, `player.left`, `player.reconnected` and `action.rejected`, but a rate-limit refusal (`GameRoom.limited` returning false) and a host `EXPORT_REPLAY` write no log line, so who flooded or exported, and when, is not recorded.

## Public exposure

**Threat.** An online server accepts connections from anyone the internet can reach; the LAN-shaped stance (loopback bind, `*` CORS is the launcher's host-mode choice, 4-letter codes) is no longer safe when the server is reachable from outside your network.

**Today.** The framework provides these server-side knobs. `--online` does **not** wire them — issue #317 deliberately left hardening defaults out of scope, so the flag runs with the LAN-shaped server defaults; an internet-facing deployment passes them to the server/API itself. Wiring them into the flag is a follow-up decision.
- **`roomCodeLength`** (default 4, online default 6 ≈ 3.1e8 codes — `packages/server/src/createGameServer.ts`): a longer code raises the guessing cost of the resolve-code path. Guessing requires the lookup throttle to be defeated anyway; the code only buys a larger space, so share links through channels you trust.
- **`minTextFilterLevel`** (default unset; the online default is `moderate` — same file): the effective filter level is the stricter of each game's own level and this floor, and when it is set without an explicit `textFilter` the server builds the default English filter (`createTextFilter` in `packages/content`), so names and chat are checked at the floored level.
- **`trustProxy`** (default off; online default on — same file): keys the per-address connect throttle and per-address room cap on the last hop of `X-Forwarded-For` (what a trusted reverse proxy stamps) instead of the transport-resolved address. Leave it off for a direct server: a direct caller could then spoof the header, and the header-first resolution in the handshake context (see the limitation below) would split its bucket.
- **`ALLOWED_ORIGINS`-only CORS** (entry option, `packages/server/src/api/createApiHandler.ts`; default loopback-only): the online default sets the allowed origin to the public URL only — never `*` (an internet-facing deployment sets it; the flag does not).
- **`maxRoomsPerAddress`** (default 5) and **`rateLimits.join`** (default 2/s, burst 30) bound one address's rooms and connections.
- **The launcher flag itself is out of scope here** (#317 shipped `--online` with the single-origin layout from #316 but deliberately left the hardening-default wiring out of scope; `roomCodeLength: 6`, `minTextFilterLevel: "moderate"`, `ALLOWED_ORIGINS` set to the public URL and `trustProxy` on are the operator's choices, not what the flag sets today).
- TLS is still out of scope: put a terminating proxy (or the tunnel) in front; the framework never serves plain HTTP from an Internet-facing bind by accident — bind to loopback and let the tunnel carry the public port.

**Honest limits.**
- A link that grants join access grants it to anyone who has the link: the per-address throttles and the code-length floor raise the cost of *guessing*, but a *leaked* code, URL or invitation is still usable by whoever holds it. Keep links in channels you trust; the per-address cap slows abuse but cannot revoke a leak.
- The matchmake context (where the static `onAuth` resolves the creator address) carries headers only — no socket address. For a direct (non-proxy) creator the address is therefore unavailable and that creator is not capped; behind a trusted proxy the header-based resolution works. The connect throttle at the WebSocket handshake carries the socket address (or the trusted proxy header with `trustProxy`), so it is the honest per-address limit for direct connections.
- A spoofed `x-real-ip`, `x-forwarded-for` or `x-client-ip` on a direct connection can split the connect bucket (the upgrade context prefers the headers over the socket address); behind a trusted proxy with `trustProxy` on, the last hop of `X-Forwarded-For` is used and the spoofed header cannot split it. This is a transport-level limit, not fixable without a transport change; it is why `trustProxy` must be on whenever the server sits behind one.
- Existing seats and reconnects keep their window: a reconnect consumes a connect token, but once admitted the seat's reconnect semantics are unchanged.
- DDoS protection beyond per-address limits is out of scope: the tunnel provider absorbs transport-level floods.

**Status.** `mitigated` server-side; residual risk `accepted: a leaked link grants join access to anyone who has it; the handshake-context header-first resolution is a known, documented limitation.`

## Open findings

Abuse cases above whose Status is open. Each is tracked by an issue; none is unfiled.

1. ~~**No per-address cap on joins and room creation** (#320)~~ — **closed.** The `join` bucket (`RateLimits.join`, default 2/s burst 30) throttles WebSocket connections per address, and `maxRoomsPerAddress` (default 5) caps concurrent rooms per creating address; both are configurable and refused with fixed client-visible messages (429 fixed body over the handshake, close 4427 for the room cap).
