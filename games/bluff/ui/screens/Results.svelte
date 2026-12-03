<script lang="ts">
import { plural } from "@openparty/game-ui";
import {
  ActionBar,
  Confetti,
  ExportReplayButton,
  PlayerSticker,
  Podium,
  StatusPanel,
} from "@openparty/game-ui/components";
import { untrack } from "svelte";
import type { BluffManager } from "../manager.js";
import type { ScoreRow } from "../viewmodels/ResultsViewModel.js";
import { ResultsViewModel } from "../viewmodels/ResultsViewModel.js";

const { manager }: { manager: BluffManager } = $props();

const vm = untrack(() => new ResultsViewModel(manager));

const isWinner = (player: ScoreRow): boolean =>
  vm.suddenDeath && vm.winners.some((winner) => winner.playerId === player.playerId);
</script>

{#snippet podiumExtra(player: ScoreRow)}
  {#if isWinner(player)}
    <span class="chip chip--sky">Won the sudden death</span>
  {/if}
{/snippet}

<div class="results stack">
  {#if vm.confetti}
    <Confetti count={40} />
  {/if}

  <div class="head">
    <h1 tabindex="-1">{vm.headline}</h1>
  </div>

  <div class="stage">
    <Podium steps={vm.podiumSteps} extra={podiumExtra} />

    {#if vm.bestFake !== undefined}
      <figure class="best-fake card taped" aria-label="Fake of the game">
        <figcaption class="best-prompt">{vm.bestFake.promptText}</figcaption>
        <blockquote class="best-text">{vm.bestFake.text}</blockquote>
        <div class="best-meta">
          <span class="best-author hand">{`by ${vm.bestFake.authorName}`}</span>
          <span class="chip">{`${vm.bestFake.votes} ${plural(vm.bestFake.votes, "vote")}`}</span>
        </div>
      </figure>
    {/if}
  </div>

  <div class="board">
    {#if vm.awards.length > 0}
      <section class="ceremony" aria-label="Awards" style:--count={vm.awards.length}>
        <h2 class="sticker">Awards</h2>
        {#each vm.awards as award (award.id)}
          <div class="award card taped">
            <span class="award-title">{award.title}</span>
            <span class="award-winners">{award.winnerNames.join(" & ")}</span>
            <span class="chip">{award.detail}</span>
          </div>
        {/each}
      </section>
    {/if}

    <ul class="standings" aria-label="Standings">
      {#each vm.rows as row (row.playerId)}
        <li class="card" class:winner={row.rank === 1 && row.score > 0} class:left={row.hasLeft}>
          <span class="rank">{`#${row.rank}`}</span>
          <PlayerSticker name={row.name} playerId={row.playerId} size={36} />
          <span class="name">{`${row.name}${row.hasLeft ? " (left)" : ""}`}</span>
          <span class="score">{row.score}</span>
        </li>
      {/each}
    </ul>
  </div>

  {#if vm.isHost}
    <ActionBar>
      <button type="button" class="btn btn--primary btn--big" onclick={() => void vm.playAgain()}>
        Play again
      </button>
      <ExportReplayButton manager={manager} />
    </ActionBar>
  {:else}
    <StatusPanel tone="wait" title="Waiting for the host" />
  {/if}
</div>

<style>
.results {
  flex: 1;
}

.head {
  text-align: center;
}

h1 {
  margin: 0.25rem 0 1rem;
  text-align: center;
}

.stage {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1rem;
}

.board {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.ceremony {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.75rem;
}

.ceremony h2 {
  margin: 0;
}

.award {
  --tape: var(--tape-3);
  width: 100%;
  padding: 0.6rem 1rem;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.35rem;
  text-align: center;
}

.award-title {
  font-family: var(--font-display);
  font-size: var(--fs-3);
}

.award-winners {
  font-weight: 700;
}

.award .chip {
  background: var(--white);
}

.best-fake {
  --tape: var(--tape-4);
  width: 100%;
  max-width: 32rem;
  margin: 0;
  padding: 0.8rem 1.2rem;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.45rem;
  text-align: center;
}

.best-prompt {
  color: var(--ink-soft);
  font-family: var(--font-hand);
  font-size: var(--fs-2);
}

.best-text {
  margin: 0;
  font-size: var(--fs-4);
  font-weight: 700;
}

.best-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 0.75rem;
}

.best-meta .chip {
  background: var(--white);
}

.standings {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.6rem;
}

.standings li {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}

.winner {
  outline: 3px solid var(--color-2, #ffd23f);
}

.left {
  opacity: 0.6;
}

.rank {
  width: 2ch;
  font-weight: 700;
}

.name {
  flex: 1;
}

.score {
  font-size: 1.2rem;
  font-weight: 700;
}

:global(main.tv) .results {
  display: grid;
  grid-template-columns: 1.2fr 1fr;
  grid-template-rows: auto minmax(0, 1fr);
  grid-template-areas:
    "head head"
    "stage board";
  /* the columns take the full row height instead of hugging their content to the top */
  align-items: stretch;
  min-height: 0;
  gap: 1.5rem 3rem;
}

:global(main.tv) .results .head {
  grid-area: head;
}

:global(main.tv) .results .stage {
  grid-area: stage;
  align-content: center;
  justify-items: center;
}

:global(main.tv) .results .board {
  grid-area: board;
  /* spread the sections across the full column height at 4k, pack them at 1080p */
  justify-content: space-between;
  gap: 1rem;
  min-height: 0;
}

:global(main.tv) .results .ceremony {
  display: grid;
  grid-template-columns: repeat(var(--count, 1), minmax(0, 1fr));
  gap: 0.5rem;
}

:global(main.tv) .results .ceremony h2 {
  grid-column: 1 / -1;
  justify-self: center;
}

:global(main.tv) .results .award {
  padding: 0.4rem 0.6rem;
}

:global(main.tv) .results .best-fake {
  max-width: none;
}
</style>
