# @openparty/launcher

Unified launcher: game server, code-resolution API, browser client (dev/prod), optional bots and demo, all in one.

| Import | What |
|---|---|
| `@openparty/launcher` | `runLauncher(config, argv)`; `Launcher`, `ProcessGroup`, `StaticSite`, `parseLaunchArgs`, `lanUrls`, `openBrowser`; `DEFAULT_PORTS` (the default game/API/client ports) and `defaultCommands(ports)` (the child-process commands the launcher runs by default); types `LaunchConfig`, `LaunchMode`, `LaunchArgs` (the parsed `launch` command line), `LaunchBots`, `LaunchDemo`, `LaunchPorts`, `LaunchCommands`, `CommandError` (the rejection of `ProcessGroup.run`, carrying the child's exit code), `PublicUrlProvider` and `PublicUrlHandle` (a public URL the launcher hands out for one local port); `DEFAULT_PROVIDER` (the provider a bare `--online` uses), `resolvePublicUrlProvider(name)` (throws a readable error for an unknown name) and `knownPublicUrlProviders()` (the names the registry carries) |

## Launch a game

A game's `launch.ts` is only config. `gameDir` is the folder that holds the game.

```ts
import { fileURLToPath } from "node:url";
import { runLauncher } from "@openparty/launcher";

await runLauncher(
  { name: "FirstToPress", gameDir: fileURLToPath(new URL(".", import.meta.url)) },
  process.argv.slice(2),
);
```

`gameDir` must contain `server.ts` (run with env `PORT` and `API_PORT` in dev/host; with env `STATIC_DIR` in prod), a `package.json` with `dev` and `build` scripts, and (for `prod`) the built `dist/`. `bun run launch <game>` runs it through `scripts/game.ts`.

## Modes and flags

| Argument | What |
|---|---|
| `dev` (default) | game server, API and Vite with hot reload, on the `DEFAULT_PORTS` ports (2567, 3001, 5173) |
| `host` | the same, plus the LAN addresses guests join on |
| `prod` | build the client with `VITE_SAME_ORIGIN=1`, then serve it on the production port (3000): one listener, the game server, the client, `/api/resolve-code` and the game WebSocket |
| `--no-browser` | do not open a browser tab |
| `--bots[=N]` | open a room for you and seat N bots once you have entered your name |
| `--demo[=N]` | a watch-only room that N bots plus a host bot play alone; the browser opens its TV view. Excludes `--bots` |
| `--bot-skill=<0..1>` | how well the bots play, 0 easy to 1 hard (default 0.5); applies to the `--bots` or `--demo` table this launch opens and is refused without one |
| `--online[=provider]` | build the client, serve it on one port and open a public URL through the given public-URL provider (default: the registry's `cloudflared`); forces `prod` mode and cannot be combined with `dev` or `host`; combines with `--bots`/`--demo` |

In prod mode no separate API port is bound: the game server serves `dist/` on the production port (`spawn env` `PORT=<production>` and `STATIC_DIR=<gameDir>/dist`), so `API_PORT` is ignored and the bot table points `apiPort` at the same port as `endpoint`. In dev and host modes the game server runs with `PORT` and `API_PORT` and the separate API port stays as documented in [HOSTING.md](../../docs/HOSTING.md).

The launcher refuses to start when a port is taken, stops everything on Ctrl+C or a closed terminal (SIGHUP), kills every spawned process if it crashes or the process exits, and exits 1 if a service dies.

## Online (public URL)

`--online` is the internet-play flag: it is exactly `prod` plus a public URL. The provider is chosen with `--online=<name>` (bare `--online` uses the default); the launcher resolves the name from its provider registry, the demo and bot join links and the opened browser tab all use the public URL, LAN addresses stay listed below it, and the printed notice reminds the host that guests need no account but anyone with the link can reach the room. Add a `publicUrlProvider` to the config to override the provider — an object with a `name` and `start(localPort) -> Promise<{ url, stop() }>`, plus an optional `onEnded?: (message) => void` called when the tunnel process dies after it started. `Stop` is called on `Launcher.stop` and on failure paths; when `onEnded` is reported the launcher restarts the tunnel instead of failing (bounded — see below).

The default provider is Cloudflare Quick Tunnel through `cloudflared`: a free, account-less tunnel. It uses `cloudflared` from `PATH` when present; otherwise it asks the host once (a y/N question) and downloads the asset matching the platform and CPU (Linux amd64/arm64, macOS amd64/arm64, Windows amd64 — Windows ARM is refused), verifies the asset's SHA-256 digest from the release metadata before marking it executable or running it, and caches it in `~/.cache/partygame/cloudflared/<version>/`. The macOS `.tgz` is verified the same way, then only the `cloudflared` entry is extracted with `tar`. A mismatch aborts the launch and deletes the file; the tunnel is supervised like every other service (`Launcher.stop` / `killNow` together with the `fatal: false` supervision path of `ProcessGroup`), and a provider that fails to start leaves nothing running. No secret or token is needed or stored. See [HOSTING.md](../../docs/HOSTING.md#playing-over-the-internet) for the limits and how to add a provider.

Two more providers ship alongside the default:

- `--online=localhost-run` — a free localhost.run SSH tunnel (`ssh -R 80:127.0.0.1:<port> nokey@localhost.run`) — no account, no token, nothing to download beyond the `ssh` client that ships with the OS. The host key is verified against the local known-hosts file (new keys learned with `StrictHostKeyChecking=accept-new`), the connection is kept alive and the tunnel is supervised like every other provider. Free domains change after a few hours; usage limits are undocumented; WebSockets were verified over a live tunnel on 2026-11-29.
- `--online=tailscale-funnel` — a stable `*.ts.net` name through a Tailscale Funnel (`tailscale funnel --yes --https=443 127.0.0.1:<port>`, ports 443/8443/10000 only, so the provider fixes 443). Free with an account: the machine must be logged in (`tailscale up`) and the tailnet must carry the `funnel` node attribute. No guest interstitial; beta; non-configurable bandwidth limits; heavy for a casual host. No token is stored anywhere.

When the tunnel process ends mid-run, it is not a fatal failure: the launcher restarts it — at most 3 attempts per death, with a backoff that grows per attempt (the `tunnelRetryDelayMs` launch config, a base of 1000 ms times the attempt number). Each restart logs `Link changed: <url>` and re-prints the join link the same way the initial launch did (the browser tab, the bot/demo join links and the QR code all point at the new URL). If every attempt fails, the launcher logs `Tunnel is down ...` and keeps running: the game server and open rooms survive a tunnel restart. A changed origin does **not** carry a guest's old seat — browser storage is per origin, so guests rejoin through the new link and re-enter their name.

## Enable `--bots`

Pass the bot kit from `@openparty/bots`. A flag for a missing option prints the usage and exits 2.

```ts
await runLauncher(
  {
    name: "FirstToPress",
    gameDir: fileURLToPath(new URL(".", import.meta.url)),
    bots: { kit: buttonKit, max: 7, default: 3 },
  },
  process.argv.slice(2),
);
```

## Enable `--demo`

`create` receives `endpoint`, `apiPort`, `bot` (the launcher's logger, plus the `--bot-skill` value when given) and `bots` (the count, between `min` and `max`); pass them to `DemoTable`.

```ts
import { DemoTable } from "@openparty/bots";

await runLauncher(
  {
    name: "FirstToPress",
    gameDir: fileURLToPath(new URL(".", import.meta.url)),
    bots: { kit: buttonKit, max: 7 },
    demo: {
      min: 2,
      max: 7,
      create: (options) =>
        new DemoTable({ ...buttonKit, ...options, isFinished: (state) => state.phase === "Done" }),
    },
  },
  process.argv.slice(2),
);
```

## Tune the config

`LaunchBots` (`bots`) is how a game seats bots beside a human; `LaunchDemo` (`demo`) is how it opens a watch-only all-bot room. The rest is all optional: `ports` (a partial of `DEFAULT_PORTS`, the TCP ports the services listen on: `game` 2567, `api` 3001, `clientDev` 5173, `production` 3000), `commands` (a partial of `defaultCommands(ports)`: `server`, `dev`, `build`; each a command array — the default `dev` runs Vite with `--strictPort --port <clientDev>`, so the launcher's port wins over the game's Vite config), `readyTimeoutMs` (30000), `openBrowser(url)`, `log(line)`, `publicUrlProvider` (the provider `--online` uses; the default registry when omitted) and `tunnelRetryDelayMs` (1000 — the base of the tunnel restart backoff; attempt N waits this much times N).

```ts
{ name: "FirstToPress", gameDir, ports: { clientDev: 5200 }, commands: { build: ["bun", "run", "build"] } }
```

Depends on: `@openparty/bots`, `@openparty/client-utils`, `@openparty/server`, `@openparty/shared`

Guide: [docs/framework/README.md#launcher](../../docs/framework/README.md#launcher)
