# Hosting a Game

## Quick Start

```bash
bun install
bun run launch wit-clash
```

`bun run launch <game>` starts the game server, the code-lookup API and the Vite client, waits until each answers, and opens
`http://localhost:5173`. Click **Host Game**: you get a room code and a share link
(`http://<host>:5173/?code=ABCD`) that joins a guest straight into your room. Each player enters a name. Player limits are per game (WitClash and Bluff take 3 to 8, Crew 3 to 5, Rush 2 to 8): the host presses **Start Game** once the minimum is met
and every seated player has entered a name.

The launcher lives in `packages/launcher`; each game's `launch.ts` configures it and the root `scripts/game.ts` runs it (`bun run launch [game]`, the game name is needed only when `games/` holds several).

Press Ctrl+C to stop everything. If any of the three processes dies, the launcher stops the rest and exits with an error.

## Launch Commands

| Command | What it does |
|---|---|
| `bun run launch <game>` | Dev mode (the default): game server, API and Vite with hot reload on `http://localhost:5173` |
| `bun run launch <game> dev` | Same as `bun run launch <game>` |
| `bun run launch <game> host` | Dev mode, and prints this machine's LAN addresses for guests |
| `bun run launch <game> prod` | Builds the client (with `VITE_SAME_ORIGIN=1`), then serves it on `http://localhost:3000` — one port, the game server, the client, `/api/resolve-code` and the game WebSocket |

The root scripts `launch:dev`, `launch:host` and `launch:prod` do the same; with several games under `games/` they first ask which game to launch.

Add `--no-browser` to any of them to skip opening a browser tab, for example `bun run launch <game> --no-browser`.
The launcher refuses to start if one of its ports is already in use.

| Port | Used for |
|---|---|
| 2567 | Game server (WebSocket) in dev/host |
| 3001 | Room-code lookup API (`GET /api/resolve-code?code=ABCD`) in dev/host |
| 5173 | Vite dev server (`launch`, `launch:dev`, `launch:host`) |
| 3000 | Built client and everything else (`launch:prod` — one port, the game server, the client, the code API and the game WebSocket) |

The defaults are defined once, in `DEFAULT_PORTS` of `@openparty/launcher`; a test fails if the Vite preset's copy drifts. A game can move them by passing `ports` to its launch (the launcher then pins Vite to the dev client port with `--port`).

## Single-origin mode

`launch:prod` (and the game server with `STATIC_DIR` / the `staticDir` option of `startServer` / `startNodeServer`) runs on **one port** instead of three: the game server serves the built client, `GET /api/resolve-code` and the Colyseus WebSocket on the same port. The client is built with `VITE_SAME_ORIGIN=1`, so at run time it derives both endpoints from `window.location.origin` — over `http` and over `https` (the endpoint rides the page's scheme, forwarding to `wss://` when the page is served through TLS). A reverse proxy, a tunnel or a shared LAN address therefore exposes exactly one port, and a guest's browser talks to its own origin for the client, the API and the game.

The layout is selected per process, not per launch:

- `bun run launch <game> prod` — one listener on port **3000** (`DEFAULT_PORTS.production`): the build runs with `VITE_SAME_ORIGIN=1`, then the game server spawns with `PORT=3000` and `STATIC_DIR=<game>/dist`. No separate `StaticSite`, no `API_PORT`, and no separate API port to firewall.
- The game server itself (`bun run launch <game> prod` is the bundled path; run `bun server.ts` with `STATIC_DIR=<dir>` yourself) takes the same option as `staticDir` or the env var. The built client is served by the game server's own HTTP transport: `index.html` at `/`, the file's own MIME type, 404 for a missing file or a folder, 400 for a malformed URL, and 404 for any path that resolves outside the served directory.
- `launch`, `launch:dev` and `launch:host` stay on the three-port layout (2567/3001/5173): the client is not built and not served by the game server.

In single-origin mode `API_PORT` is ignored (the frame reports the game port as `apiPort`), and the readiness probe checks the game port for both the WebSocket and the code API. `launch:prod` opens the game on the same URL the launcher would have opened for the static client.


## Playing Over LAN

Players on the same network open `http://<YOUR-LAN-IP>:5173` (`:3000` with `launch:prod`). The client talks to the game server and the API
on the same host name as the page, so no configuration is needed. In dev/host make sure your firewall lets other machines reach the client port, 2567 and 3001; in prod the single port 3000 covers all three.

The room-code API binds to your own machine by default, so strangers cannot look up codes; for LAN play use `bun run launch <game> host`,
which starts it on every interface and allows any origin (`HOST=0.0.0.0`, `ALLOWED_ORIGINS=*`). The game server (2567) is reachable from the LAN either way.
For internet play, the online defaults are: `roomCodeLength: 6`, `minTextFilterLevel: "moderate"`, `trustProxy: true` and `ALLOWED_ORIGINS` set to your public origin only (never `*`) — passed as options to the game server and the API — with a TLS-terminating proxy in front. **`--online` does not wire them today** (issue #317 deliberately left hardening defaults out of scope): the flag runs with the LAN-shaped server defaults, so an internet-facing deployment passes them itself. What the framework does and does not protect is listed in the [threat model](security/threat-model.md); see [Playing Over the Internet](#playing-over-the-internet).

### Finding your LAN IP

`bun run launch <game> host` prints it. Otherwise:

```bash
# Windows
ipconfig | findstr "IPv4"

# macOS
ipconfig getifaddr en0

# Linux
hostname -I
```

## Playing Over the Internet

```bash
bun run launch <game> --online
```

`--online` builds the client, serves it on the production port (3000, single-origin) and opens a public URL. The printed and opened links, the TV view and the QR code in the waiting room all ride the public URL; the LAN addresses stay listed below them. Guests need no account and no install — they open the printed link on any browser.

The provider is chosen with `--online=<name>` (bare `--online` uses the default):

| Provider | `--online=` | Needs | Limits (checked 2026-11-29) |
|---|---|---|---|
| Cloudflare Quick Tunnel (default) | `cloudflared` | `cloudflared` on `PATH`, or a once-per-release download | Free, account-less; address changes every run; anyone with the link can reach the room |
| localhost.run | `localhost-run` | the `ssh` client on `PATH` | Free, account-less SSH tunnel; free domains change after a few hours; WebSockets verified over a live tunnel (2026-11-29); no documented usage limits |
| Tailscale Funnel | `tailscale-funnel` | `tailscale` on `PATH` and an already-logged-in node on a tailnet | Free with an account; stable `*.ts.net` name; ports 443/8443/10000; beta; non-configurable bandwidth limits; heavy for a casual host |

No provider writes a token or secret to disk or logs: none of them needs one (the default and `localhost-run` need nothing at all beyond the binary; `tailscale-funnel` rides the tailnet membership of the machine running `tailscale`). See each provider below for the details.

### How the default provider works

- `cloudflared` from `PATH` is used as-is. Otherwise the host is asked once whether to download it (a y/N prompt; a non-interactive run refuses and prints the manual-install hint). Download happens once per release; no account, no token and no secret is stored anywhere.
- The release metadata (`https://api.github.com/repos/cloudflare/cloudflared/releases/latest`) picks the asset for the platform and CPU (Linux amd64/arm64, macOS amd64/arm64, Windows amd64 — Windows ARM has no asset and is refused). The asset's SHA-256 digest from the release metadata is verified before the file is marked executable or run; a mismatch aborts the launch and deletes the file.
- The binary is cached in `~/.cache/partygame/cloudflared/<version>/`; a Linux/Windows binary is used directly, a macOS `.tgz` is verified, then only the `cloudflared` entry is extracted with `tar` (nothing else is marked executable).
- The tunnel process is supervised like the other services: stopping the launcher (Ctrl+C) or any service dying stops it. An unexpected exit is **not** fatal — the launcher restarts the tunnel (see below).

### localhost.run

`--online=localhost-run` tunnels the game port over SSH (`ssh -R 80:127.0.0.1:<port> nokey@localhost.run`) — no account, no token, nothing to download beyond the `ssh` client that ships with macOS, Linux and Windows. The public URL is the free `*.lhr.life` address the tunnel reports; the host key is verified against the local known-hosts file (new keys are learned on first use with `StrictHostKeyChecking=accept-new`), the connection is kept alive and the tunnel process is supervised like the other providers (exits reported through `onEnded`, restarts by the launcher).

Limits (checked 2026-11-29): free domains change after a few hours (a stable name needs a paid custom domain or an account with an SSH key); usage limits are not documented on the docs page; WebSockets were verified over a live tunnel on 2026-11-29. Known trade-off: the guest-visible URL does not survive the host's laptop being closed, so rooms rejoin through the new link.

### Tailscale Funnel

`--online=tailscale-funnel` exposes the game port through a Tailscale Funnel — a stable `*.ts.net` name on the host's tailnet. The command is `tailscale funnel --yes --https=443 127.0.0.1:<port>` (only `443`, `8443` and `10000` are allowed, so the provider fixes 443), supervised exactly like the other providers (exits reported through `onEnded`, restarts by the launcher).

Limits (checked 2026-11-29): free with an account — the machine must already be logged into a tailnet (`tailscale up`) with the `funnel` node attribute (the CLI adds it to the tailnet policy file on enable); beta and only ports 443/8443/10000; DNS names in the tailnet's own domain (`*.ts.net`) only; non-configurable bandwidth limits; requires the open source variants on macOS. No guest interstitial — anyone with the link can reach the room, same as the other providers. The funnel is tied to the foreground `tailscale funnel` process the launcher spawns, so closing the launcher (or the machine) ends it — a restart gives the same stable name back, unlike the address-changing tunnels.

### When the link changes

A Cloudflare Quick Tunnel reboots once in a while, and a dead tunnel gives a new public URL on restart. The launcher restarts a dying tunnel automatically — at most 3 attempts per death, with a backoff that grows per attempt (the `tunnelRetryDelayMs` launch config, a base of 1000 ms times the attempt number). Each successful restart logs `Link changed: <url>` (and `Public URL: <url>`) and re-prints the join link the same way the initial launch did — the opened browser tab, the bot/demo join links and the QR code in the waiting room all point at the new URL. If every attempt fails, the launcher logs `Tunnel is down ...` and keeps running: the game server and open rooms survive a tunnel restart, because they are local processes.

Restarting gives a **new origin**, which means:

- Guests must open the new link; anything they had bookmarked, in a QR code or on screen pointing at the old URL is dead.
- A changed origin does **not** carry a guest's old seat: browser storage and cookies are per origin, so a guest who rejoins through the new link gets a fresh seat check — they re-enter their name. A stable, account-based public URL (`--online=tailscale-funnel`, a stable `*.ts.net` name) avoids the restart case; the launcher still reports a changed origin on each tunnel restart.

The waiting room shows an **Online** badge when the page is served from a public origin (anything not loopback, private-range or `.local`) and a **LAN** badge otherwise, with a **Copy link** button next to the share link; the copy-code button is unchanged.

### Quick-tunnel limits

A Cloudflare Quick Tunnel is free and account-less, but the address changes every run, anyone with the link can reach the room, and the tunnel carries only the single port that `single-origin` mode serves (the game port). The same holds for `localhost-run` — the free domain changes after a few hours, no limits are documented and the URL changes with every run; Tailscale Funnel is the stable-URL option within a tailnet. A direct, internet-facing exposure is only as strong as the online defaults above; see [threat-model](security/threat-model.md) for what is and is not protected.

### How to add a provider

A `PublicUrlProvider` is `{ name, start(localPort) -> Promise<{ url, stop() }> }`. The provider may also carry an optional `onEnded?: (message) => void`, called when its tunnel process ends after it started — that is the launcher's restart path, so a provider that knows its tunnel dies should report it there. The launcher's provider registry (`packages/launcher/src/providers/index.ts`) maps names to constructors; add one and pass it through the launch config — a game can override the provider entirely with `publicUrlProvider`.

## Deploying to a free cloud tier

A host who wants a link that outlives their laptop can deploy one game as a single container to a free cloud tier and put its client on a free static host. The image is `deploy/Dockerfile`: one build arg (`GAME`, the folder under `games/` the image builds and serves, default `wit-clash`), the Bun server in single-origin mode — the built client, `GET /api/resolve-code`, `GET /healthz` and the game WebSocket on one port. It builds the client with `VITE_SAME_ORIGIN=1`, so at run time the browser derives both endpoints from `window.location.origin`.

```bash
docker build -f deploy/Dockerfile --build-arg GAME=wit-clash -t openparty-game .
docker run --rm -p 3000:3000 -e ALLOWED_ORIGINS=https://<your-public-origin> openparty-game
```

The container runs the Bun server (`games/<game>/server.ts`) with:

| Variable | Default in the image | Set where |
|---|---|---|
| `PORT` | `3000` (the Dockerfile default; a platform that injects `PORT` at runtime overrides it) | the platform |
| `HOST` | `0.0.0.0` (baked) | the platform |
| `ALLOWED_ORIGINS` | **not baked** — leave unset keeps the loopback default, which blocks the browser from reading the code API from a public origin | runtime env var, e.g. `https://<your-public-origin>` |
| `TRUST_PROXY` | `true` (baked — every request passes the platform's TLS proxy) | the platform |
| `STATIC_DIR` | `dist` (baked) | the platform |

`TRUST_PROXY=true` is only safe behind the platform's proxy (which records the client's address in `X-Forwarded-For`); it keys the per-address connect throttle, the code API's throttle and the room cap on the last hop of that header. The health check is `GET /healthz` on the game port (plain `PORT`, no path prefix): 200 with `{ "status": "ok" }`, answered before the CORS allow-list, the preflight and the throttle, carrying no secrets — point the platform's health check at it and leave the rest of the mount as is.

**Rooms live in memory.** `RoomCodeService` and `GameRoom` hold everything in the process and there is no persistence: a sleep, a restart or a redeploy loses every room, and a guest rejoins as a fresh seat. Players reconnect only while the process stays up. Free tiers are for parties, not public services.

### Render free web service (simplest)

The easiest free host: no card, managed TLS certificates, single instance, WebSockets supported on web services.

1. Push the repository to GitHub.
2. Render dashboard → *New* → *Web Service* → connect the repository.
3. Settings: **Runtime** = *Docker*; **Dockerfile path** = `deploy/Dockerfile`; **Build Command** — leave empty (the Dockerfile is self-contained); **Docker build args** — `GAME=wit-clash`.
4. **Environment variables**: `ALLOWED_ORIGINS=https://<your-public-origin>` (Render injects `PORT` itself, so leave `PORT` unset; `HOST`, `STATIC_DIR` and `TRUST_PROXY` are baked into the image).
5. **Health check path** = `/healthz`.
6. Deploy. Render gives you a public `https://<service>.onrender.com` URL.

Limits (checked 2026-11-29, [Render docs](https://render.com/docs/free)): a Free web service **spins down after 15 minutes without inbound traffic** (HTTP requests or WebSocket messages) and takes about a minute to wake; spun-down services consume no instance hours. Each workspace gets **750 free instance hours per calendar month**, reset monthly (web services only). Filesystem is **ephemeral** — anything written at runtime is lost on redeploy, restart or spin-down. Single instance — no scaling beyond one; no persistent disks, no edge caching. A live party keeps the service awake (WebSocket messages count); an idle one does not. If you run the party with nobody in the room, the service sleeps anyway.

### Oracle Cloud Always Free VM (most robust)

The most reliable option: a plain VM means no scale-to-zero. The catch is setup — it needs a card for verification (unverified) and a manual Oracle Cloud Console walkthrough, and the Always Free compute is a small fixed set (home region): up to 2 `VM.Standard.E2.1.Micro` instances or 1,500 OCPU hours per month (≈2 OCPUs + 12 GB memory, Ampere A1), with error-on-capacity reported when the shape is unavailable. It is the right choice when a party outlives a laptop but not for a one-off evening.

1. Create a free Oracle Cloud account (card verification; the verification requirement is unverified — re-check Oracle's docs).
2. Create an Always Free VM in your home region (2 Micro or Ampere A1 as available; not in every region — capacity errors are common).
3. Install Bun on the VM, clone the repository, then `bun install --frozen-lockfile && bunx turbo run build --filter=@openparty/wit-clash^... && cd games/wit-clash && VITE_SAME_ORIGIN=1 bun run build`.
4. Run `PATH=… bun server.ts` (or via a process manager such as systemd) with `PORT=<port>`, `HOST=0.0.0.0`, `ALLOWED_ORIGINS=https://<your-domain>`, `TRUST_PROXY=true` (behind a TLS-terminating proxy — e.g. a Caddy/nginx front or an Oracle load balancer) and `STATIC_DIR=dist`.
5. Point a domain (or the VM's public IP) at the service and put a TLS-terminating proxy in front; `TRUST_PROXY=true` keys the throttles and the room cap on the real client address.

The guide does not deploy automatically: the VM is yours to keep alive (a plain VM can be kept up by anything that pings it; an idle instance risks being reclaimed — that behavior is reported but unverified, re-check Oracle's docs).

### GitHub Pages static client (client-only alternative)

If you would rather not serve the client from the container, build it separately and host it on GitHub Pages — the server still holds the rooms in memory, so the client alone on Pages is only useful for a host who runs the server somewhere persistent (the Render or Oracle paths above).

1. In `games/<game>`, build the client with the server's public endpoints at build time:
   `VITE_SERVER_ENDPOINT=wss://<your-server-origin> VITE_API_BASE=https://<your-server-origin> bun run build` (the endpoint is the full WebSocket URL; the API base is the bare origin — see [Behind HTTPS and a reverse proxy](#behind-https-and-a-reverse-proxy) for the exact prefix rules this client uses).
2. Publish the `dist/` folder (GitHub Pages: branch or Actions workflow).

Limits (checked 2026-11-29, [GitHub docs](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)): recommended source limit 1 GB, published site no larger than 1 GB, soft bandwidth 100 GB/month, soft 10 builds/hour, not for commercial or SaaS use, no WebSocket — Pages serves the static client only, and an HTTPS page derived over a public origin still needs the server to answer `/api/resolve-code` and the WebSocket on that origin.

### Limits table and warnings

| Provider | $0 | WebSocket | Idle behaviour | Notes | Source (checked 2026-11-29) |
|---|---|---|---|---|---|
| Render free web service | yes | yes (web services) | sleeps after 15 min idle (~1 min wake), 750 h/month | single instance, ephemeral filesystem | https://render.com/docs/free |
| Oracle Cloud Always Free VM | yes (card, unverified) | yes (plain VM) | idle/capacity risk (reported, unverified) | setup-heavy, home region, 2 Micro or 1,500 OCPU h/month | https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm |
| GitHub Pages (static client) | yes | no | n/a (static) | 1 GB, 100 GB/month soft, no SaaS | https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits |

Warnings: **rooms are lost on sleep, restart or redeploy** (memory-only state); **players reconnect only while the process stays up** (the seat hold is an in-process 60 s window — the server must stay alive to reseat anyone); **the free tiers are for parties, not public services** — Render suspends the service when the 750 h/month runs out, and GitHub Pages may throttle or refuse an over-quota site.

### Cloud trade-off table (shortened, from the milestone research)

| Option | $0 | Account | WebSocket | Fit for in-memory rooms | Source |
|---|---|---|---|---|---|
| Cloudflare Quick Tunnel (launcher default) | yes | no | yes | good (runs on the host; no sleep) — see [Playing Over the Internet](#playing-over-the-internet) | https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/ |
| Render free web service | yes | yes | yes | ok while a party is connected; rooms lost on sleep/restart | https://render.com/docs/free |
| Oracle Cloud Always Free VM | yes | yes (card) | yes | very good, most setup | https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm |
| GitHub Pages (static client) | yes | yes | no | client only | https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits |
| Koyeb free instance | yes (disputed) | yes | listed | ok, availability uncertain | https://www.koyeb.com/pricing |
| Google Cloud Run | partial (billing) | yes | yes | poor — 60 min WebSocket timeout, no shared memory | https://docs.cloud.google.com/run/docs/triggering/websockets |
| Fly.io | trial only | yes | yes | n/a (no free tier for new orgs) | https://docs.fly.io/about/pricing |

What breaks in-memory rooms: scale to zero or idle sleep (Render), more than one instance, request timeouts that cut WebSockets (Cloud Run 60 min max), and any restart or redeploy. A tunnel from the host avoids all of these — it fails only when the host machine sleeps or goes offline.

## Playtesting alone

```bash
bun run launch wit-clash --bots   # dev stack + your room; 3 bots join once you enter your name
bun run bots wit-clash ABCD 3     # add 3 bots to a room you already created
```

You are the host: press Start Game (the game's minimum, bots included) and Next Round; the game does not start by itself. The bots answer and vote on their own.
For another number of bots use `bun run launch <game> --bots=N` (1 to the game's max players - 1); `bun run bots` takes `--endpoint` and `--api-port`. Ctrl+C removes the bots.

```bash
bun run launch wit-clash --demo   # watch-only room: bots play one game, the browser opens its TV view
```

`--demo=N` sets the bots (the game's min players - 1 to max players - 1, default 3), plus a host bot. Nobody can take a seat; the TV stays on the final results. Ctrl+C stops it. Not combinable with `--bots`.

## Play in the terminal

```bash
bun run play wit-clash              # host a room; 3 bots join; uses the server on 2567/3001 or starts its own
bun run play wit-clash --join=ABCD  # join a room as a normal player
bun run demo wit-clash              # all-bot game, narrated; prints PASS/FAIL (--bots N bots, 2 to 7, default 3) — WitClash-only
```

`play` needs a game with a terminal entry: WitClash has one, the other bundled games do not. You are the host in `play`; browser players can join the same room with the printed code while Vite runs.

## Joining by QR Code

The waiting room shows a QR code of `<address>/?code=ABCD` next to the room code. Players scan it with their phone camera and land in the room; the
page joins the code straight away. The address is the one the host's browser used, so open the game through the LAN address
(`http://<YOUR-LAN-IP>:5173`), not `localhost`, or the QR code points guests at their own machine.

## TV Mode

A TV (or any big screen) can watch a room without taking a player seat:

1. Open the game on the TV browser and enter the room code, then press "Watch on a TV". Or open `http://<YOUR-LAN-IP>:5173/?tv=ABCD` directly.
2. The TV shows the room code, the QR code and the players in the lobby, and then each phase's screen and the scoreboard in large type. It has
   no controls and does not count as a player (the lobby lists how many TVs are watching).

## Host Controls in the Lobby

- Remove a player: press "Remove" beside their name, then "Yes". A removed player cannot rejoin the room and sees the reason on the welcome screen.
- Settings: the host edits the game's lobby options (the form is generated from the game's options schema, so what appears depends on the game); limits are enforced by the server and a rejected value is shown and reverted.
  Other players see the settings read-only.

## Adding Categories and Prompts (WitClash)

WitClash's content is its category files in `games/wit-clash/content/categories/`. Drop a `.jsonc` file in and restart the server; there is no code change.
The file format and rules are in [`games/wit-clash/content/categories/README.md`](../games/wit-clash/content/categories/README.md).
The server refuses to start with fewer than 3 categories. Other games load their own content (Bluff: `content/prompts.jsonc`).

## Behind HTTPS and a reverse proxy

When the page is served over HTTPS or from an origin that cannot reach `host:port` directly, point the client at your own origin through a reverse proxy instead. Two paths are enough (the prefixes are arbitrary; `/game` and `/api` shown):

| Path on the public origin | Forward to | Notes |
|---|---|---|
| `/game` (plus anything after it) | game port `2567` | Must forward the WebSocket upgrade. Forward **stripping** the prefix: before opening the socket the client issues an HTTP matchmake call to `<endpoint path>/matchmake/...`, and the game server answers that at a root-relative `/matchmake/...` — so the server must see the request without your prefix. |
| `/api` (plus anything after it) | API port `3001` | Forward **without stripping**: the API answers exactly `GET /api/resolve-code`. |

Then run or build the client with:

```sh
VITE_SERVER_ENDPOINT=wss://your-origin/game VITE_API_BASE=https://your-origin bun run dev   # or: bun run build
```

- `VITE_SERVER_ENDPOINT` is used verbatim as the game server URL and skips `VITE_SERVER_HOST`/`VITE_GAME_PORT`.
- `VITE_API_BASE` is a bare origin (protocol + host, **no** `/api` suffix): the client appends exactly `/api/resolve-code` to it, with no port — so `https://your-origin` reaches an API answering at `/api/resolve-code`. It wins over `VITE_API_PORT`.
- Without either variable, an HTTPS page still derives its endpoint from its own protocol (`https://<page host>:2567`), which is what you want when TLS terminates directly on those ports.

Behind such a proxy every request reaches the code API from the proxy's own address, so its per-address throttle treats all your clients as one caller. If your proxy records the client's real address in `X-Forwarded-For` (nginx with `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`), set `TRUST_PROXY=true` and the API keys its throttle on the last hop of that header instead — each client gets its own bucket again. Enable it only when every request really passes your trusted proxy: a direct caller could otherwise spoof the header to split or share buckets.

The reverse proxy itself is not exercised by this repo's tests. The forwarding rules above follow from how the client builds its request URLs — the matchmake call carries the endpoint's path, the room-code lookup appends `/api/resolve-code` to `VITE_API_BASE` — and where each backend answers; they are not a live-proxy test.

## Environment Variables

### Server

| Variable | Default | Description |
|---|---|---|
| `PORT` | `2567` | Game server (WebSocket) port |
| `API_PORT` | `3001` | Room-code lookup API port |
| `HOST` | `127.0.0.1` | Interface the room-code API binds; `0.0.0.0` for every interface (the game server listens on all of them anyway) |
| `ALLOWED_ORIGINS` | loopback origins, any port | Comma-separated browser origins allowed to read the API; `*` for all. Needed when guests' pages are not on localhost |
| `TRUST_PROXY` | off | Set `true` to key the code API's per-address throttle and the game server's per-address connection throttle and room cap on the last hop of `X-Forwarded-For`; only behind a trusted reverse proxy that records the client's real address. See [Behind HTTPS and a reverse proxy](#behind-https-and-a-reverse-proxy) |
| `STATIC_DIR` | — | Directory of a built client to serve on the game port, alongside the code API (single-origin mode). When set, the game port is the only listener: no separate API port is bound and `API_PORT` is ignored. See [Single-origin mode](#single-origin-mode) |
| `WITCLASH_CONTENT_DIR` (WitClash) | `games/wit-clash/content/categories` | Directory holding WitClash's category files |

Other server limits are set as options of `createGameServer` (see the [framework README](framework/README.md)), not environment variables: `maxRooms` caps the number of concurrent rooms (default 100) and `maxRoomsPerAddress` caps the rooms one address may own (default 5; `Infinity` removes it) — a create beyond either is refused with the fixed "Server is full" / "Too many requests from this address" message. `roomCodeLength` sets the letters in a freshly generated room code (default 4; online default 6, accepted range 4–8). `minTextFilterLevel` floors every game's text-filter level (the online default is `"moderate"`); when set without an explicit `textFilter` the server builds the default English filter. Rate limits (`rateLimits`) throttle player actions, name changes, `/api/resolve-code` and WebSocket connections per remote address; an exhausted address gets HTTP 429 with `Retry-After` over the code API and a fixed `429` body at the connect handshake.

### Client

Read by Vite at dev or build time.

| Variable | Default | Description |
|---|---|---|
| `VITE_SERVER_HOST` | the page's host name | Host of the game server and API, when they are not on the same host as the page |
| `VITE_GAME_PORT` | `2567` | Game server port |
| `VITE_API_PORT` | `3001` | API port |
| `VITE_SERVER_ENDPOINT` | — | Full game server URL (e.g. `wss://your-origin/game`); used verbatim, skips the host/port form. See [Behind HTTPS and a reverse proxy](#behind-https-and-a-reverse-proxy) |
| `VITE_API_BASE` | — | Bare origin the client appends `/api/resolve-code` to (e.g. `https://your-origin` — no `/api` suffix); used verbatim, wins over `VITE_API_PORT` |
| `VITE_SAME_ORIGIN` | — | Set to derive both endpoints from the page's own origin (`window.location.origin`): the same port serves the client, the code API and the game server. Used by `launch:prod`; the client builds its requests from the origin at run time, so no host or port is needed at build time. See [Single-origin mode](#single-origin-mode) |

The launcher always uses the default ports. To move them, start the pieces yourself (below) and give the client the matching `VITE_GAME_PORT` and `VITE_API_PORT`.

## Manual Launch

Shown for WitClash; the same two steps work for any game with a `server.ts` (WitClash and Bluff) in its folder:

```bash
# Terminal 1: game server and API (PORT and API_PORT optional)
cd games/wit-clash && bun server.ts          # or: bun run dev:server (hot reload)

# Terminal 2: client
cd games/wit-clash && bun run dev            # Vite on http://localhost:5173
```

For a production client, run `bun run build` in the game's folder and serve its `dist/` with any static file server.

## Maintainer: branch protection

CI cannot stop a direct push to `main` on its own. In the GitHub repository settings (Settings, Branches, rule for `main`) enable:

- Require a pull request before merging.
- Require status checks to pass before merging, and select every job by name: `lint`, `agents`, `boundaries`, `conventions`, `exports`, `unused`, `typecheck`, `test`, `template-smoke`, `bundle`, `gates`, `mutation`.
- Require branches to be up to date before merging.
- Do not allow bypassing the above settings.

`gates` and `mutation` run on pull requests only, so they are required there and never on direct pushes.


## Maintainer: changing a gate

A PR that edits a gate (check, bundle-size and mutation scripts, `scripts/bundle-budget.json`, `scripts/exports.snapshot.json`, `scripts/vitest.config.ts` and `scripts/tsconfig.json`, CI workflows and actions, `lefthook.yml`, `biome.json` and its plugins, root `vitest.config.mts`, `knip.json`, `turbo.json`, the root `tsconfig.base.json` and the shared presets `packages/config/src/vitest.ts`, `tsconfig.base.json`, `tsconfig.game.json` and `node-test-setup.ts`, gate scripts in a `package.json`, strict `tsconfig` options, suppressions and skipped tests) needs the `gate-change` label before the `gates` job passes. Only the repository owner's label counts: the job reads the PR's issue events through the API and ignores `gate-change` and `no-test-needed` unless the owner added them (an owner-less or organisation repository therefore counts none). `gates` lives in its own workflow (`.github/workflows/gates.yml`) that also runs when a label is added or removed, so the label takes effect without a new push.

`gates` triggers on `pull_request_target`, so the workflow file and `scripts/check*` come from the base branch, not from the PR: editing them in a PR cannot switch the job off (the edit itself is a `protected-path` violation that fails until the owner labels it, and the new version only takes effect after merge). The PR is checked out into `pr/` as data only and diffed against the base. Never add `bun install` or any step that executes files from `pr/` to this job: `pull_request_target` has a token with repository access. The scripts it runs must stay on `node:` builtins. The other `ci.yml` jobs still run the PR's own code by design.

`untested-change` and mutation cover the same game files: `src/**`, `ui/**/*.ts` (viewmodels), `bots/**/*.ts`, `terminal/**/*.ts` and `gamePackage.ts`; `gamePackage.ts` is also in the coverage include. Left out on purpose: `.svelte` screens (Stryker's JS mutator cannot parse them; `untested-change` still covers `src` only for them, and coverage includes them) and the entry stubs `ui/main.ts`, `bots/cli.ts`, `terminal/play.ts`, `terminal/demo.ts`, `server.ts`, `launch.ts` (no logic, excluded from coverage).

Per-package and per-game `vitest.config.ts` files are deliberately not protected: every new package or game adds one (`bun run new`), so protecting them would force the label on routine PRs. The residual risk is a PR narrowing a `coverage` glob there; the root `vitest.config.mts` thresholds and the `untested-change` rule stay in force, and a reviewer should read any such diff.

Locally the pre-commit hook runs the same check on staged files. To commit an intended gate edit, skip only that step: `LEFTHOOK_EXCLUDE=gates git commit ...`. Biome and `check:paths` still run, and CI still requires the label.

## Maintainer: a change that needs no test

`gates` also fails a PR that changes `packages/*/src/` or `games/*/src/` without changing a `*.test.ts` in the same package or game (`d.ts` files, pure renames and removals are exempt). For a change with nothing to test, such as a comment or type-only edit, a maintainer adds the `no-test-needed` label. It overrides only this rule; `gate-change` does not. The pre-commit hook skips this rule, so tests can be committed separately. Create the label once in the repository settings.

## Knip configuration hints on headless games

`bun run check:unused` matches every game against one `games/*` workspace block in `knip.json`, which lists the entry and project patterns of a full game (`server.ts`, `launch.ts`, `bots/cli.ts`, `terminal/*.ts`, `ui/**`, `bots/**`, `terminal/**`, `**/*.svelte`). A game that lacks some of those files prints one line per pattern that matches nothing, under "Configuration hints":

```text
Refine entry pattern (no matches)
Refine project pattern (no matches)
Extension in project not registered as a compiler   (for **/*.svelte, when the game has no Svelte files)
```

The hints are expected noise: they never fail the gate — `unused` fails only on genuinely unused files, exports and dependencies. Knip has no way to mark a pattern optional per game; silencing them means editing `knip.json` (a per-game workspace block with just the patterns that match) or adding the global `--no-config-hints` flag to the gate script — both are gate config that needs the `gate-change` label (see "Maintainer: changing a gate"). Until then, ignore the lines when the rest of the run is clean.
