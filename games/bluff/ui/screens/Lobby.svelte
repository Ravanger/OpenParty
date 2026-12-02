<script lang="ts">
import { WaitingRoomViewModel } from "@openparty/game-ui";
import { HowToPlay, HowToPlayButton, LobbyScreen } from "@openparty/game-ui/components";
import { untrack } from "svelte";
import { contentRatingLine, createHowToPlay, howToPlaySteps } from "../howToPlay.js";
import type { BluffManager } from "../manager.js";
import { LobbySettingsViewModel } from "../viewmodels/LobbySettingsViewModel.svelte.js";

const { manager }: { manager: BluffManager } = $props();

const vm = untrack(() => new WaitingRoomViewModel(manager));
const settings = untrack(() => new LobbySettingsViewModel(manager));
const howToPlay = untrack(() => createHowToPlay(manager));
const steps = $derived(howToPlaySteps(manager.state));
const ratingLine = $derived(contentRatingLine(manager.state));

$effect(() => () => vm.destroy());
</script>

<LobbyScreen {vm} {settings}>
  {#snippet extra()}
    <div class="lobby-extras">
      {#if ratingLine}
        <p class="content-rating">{ratingLine}</p>
      {/if}
      {#if !manager.isSpectator}
        <HowToPlayButton vm={howToPlay} />
      {/if}
      <HowToPlay vm={howToPlay} {steps} />
    </div>
  {/snippet}
</LobbyScreen>

<style>
  .lobby-extras {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .content-rating {
    margin: 0;
    color: var(--ink-soft);
    font-family: var(--font-hand);
    font-size: calc(var(--fs-3) * var(--scale, 1));
    text-align: center;
  }
</style>
