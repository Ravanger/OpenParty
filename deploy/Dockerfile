# One game, one container: the built client, the /api/resolve-code code API and the game WebSocket
# on one port (single-origin mode). The game server runs the Bun entry (packages/server/src/bun.ts).
#
#   docker build -f deploy/Dockerfile --build-arg GAME=wit-clash -t openparty-game .
#   docker run --rm -p 3000:3000 -e ALLOWED_ORIGINS=https://<your-public-origin> openparty-game
#
# GAME is the folder under games/ the image builds and serves (default wit-clash).

FROM oven/bun:1 AS build
ARG GAME=wit-clash
WORKDIR /repo
COPY . .
RUN bun install --frozen-lockfile
# Framework packages first, then the one game's client with VITE_SAME_ORIGIN=1 so the built client
# derives both endpoints from window.location.origin (single-origin mode).
RUN bunx turbo run build --filter=@openparty/$GAME^...
RUN cd games/$GAME && VITE_SAME_ORIGIN=1 bun run build

FROM oven/bun:1-slim AS runtime
ARG GAME=wit-clash
WORKDIR /repo
COPY --from=build /repo ./
ENV HOST=0.0.0.0 \
    STATIC_DIR=dist \
    TRUST_PROXY=true \
    PORT=3000
# ALLOWED_ORIGINS is a runtime env var, not a build argument: the public origin is only known after
# deploy, and the browser must be allowed to read the code API from it. Set it per deploy, e.g.
#   -e ALLOWED_ORIGINS=https://<your-public-origin>
# Leaving it unset keeps the loopback default (safe, but the public client cannot read the API).
WORKDIR /repo/games/$GAME
EXPOSE 3000
CMD ["bun", "server.ts"]
