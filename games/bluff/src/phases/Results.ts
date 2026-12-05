import { endIfBelowMinimum, playAgainAction } from "@openparty/core";
import { ACTION } from "../actions.js";
import { writeAwards, writeBestFake } from "../awards.js";
import { META } from "../meta.js";
import type { BluffPhase } from "../private.js";
import { Round, TOO_FEW_PLAYERS_NOTICE } from "../round.js";

export const Results: BluffPhase = {
  onEnter: (ctx) => {
    new Round(ctx).writeScoreboard();
    writeAwards(ctx);
    writeBestFake(ctx);
  },
  onRosterChange: (ctx) => {
    new Round(ctx).pruneDeparted();
    endIfBelowMinimum(ctx, META.minPlayers, TOO_FEW_PLAYERS_NOTICE);
  },
  actions: {
    [ACTION.PLAY_AGAIN]: playAgainAction(),
  },
};
