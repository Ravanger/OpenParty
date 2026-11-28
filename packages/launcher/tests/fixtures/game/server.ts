import { startNodeServer } from "@openparty/server/node";
import { TAP_PUBLIC_FIELDS, TAP_ROOM, TapGame, TapState } from "../tapGame.js";

await startNodeServer({
  greet: false,
  port: Number(process.env.PORT),
  // Single-origin prod mode: the game port serves the built client too, so no separate API port.
  ...(process.env.STATIC_DIR !== undefined && process.env.STATIC_DIR !== ""
    ? { staticDir: process.env.STATIC_DIR }
    : { apiPort: Number(process.env.API_PORT) }),
  games: [
    {
      roomName: TAP_ROOM,
      definition: TapGame,
      stateClass: TapState,
      publicFields: TAP_PUBLIC_FIELDS,
    },
  ],
});
