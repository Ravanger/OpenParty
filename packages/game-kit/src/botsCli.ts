import { ROOM_CODE_LENGTH, ROOM_CODE_MAX_LENGTH } from "@openparty/shared";
import type { BaseGameState } from "@openparty/shared/schema";
import { BadBotsArgsError, runBotsCommand } from "@openparty/terminal";
import {
  processIo,
  unavailablePrompter,
  unavailableRunLauncher,
  unavailableStartServer,
} from "./io.js";
import type { GameDeclaration, GameKitIo, GameMeta } from "./types.js";

/** The usage line for the `bots` command, bounded by the game's seats. */
const botsUsage = (meta: GameMeta): string =>
  `Usage: bun run bots <CODE> [count=3] [--endpoint ws://localhost:2567] [--api-port 3001] [--bot-skill=0..1]\nCODE is ${ROOM_CODE_LENGTH}-${ROOM_CODE_MAX_LENGTH} letters; count is 1 to ${meta.maxPlayers - 1}.`;

/** The `bots` entry's default io: the real process; it needs no prompter, server starter or launcher. */
export const botsIo: GameKitIo = {
  ...processIo(),
  prompter: unavailablePrompter("bots"),
  startServer: unavailableStartServer("bots"),
  runLauncher: unavailableRunLauncher("bots"),
};

/** The `bots <CODE> [count]` entry: seats bots in a room made elsewhere; the SIGINT handler removes them and exits 0. */
export async function botsCli<TState extends BaseGameState, TContent>(
  pkg: GameDeclaration<TState, TContent>,
  io: GameKitIo = botsIo,
): Promise<void> {
  const kit = pkg.botKit;
  if (kit === undefined) {
    io.error("This game declares no bots.");
    io.exit(1);
    return;
  }
  const usage = botsUsage(pkg.meta);
  try {
    await runBotsCommand({
      kit,
      maxBots: pkg.meta.maxPlayers - 1,
      argv: io.argv,
      out: io.log,
      err: io.error,
      usage,
      bot: { log: io.log },
      onInterrupt: (stop) => io.onSignal("SIGINT", () => void stop().finally(() => io.exit(0))),
    });
  } catch (error) {
    io.exit(error instanceof BadBotsArgsError ? 2 : 1);
  }
}
