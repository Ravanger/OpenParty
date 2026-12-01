<script lang="ts">
import { plural } from "@openparty/game-ui";
import { Confetti, PhaseTimer } from "@openparty/game-ui/components";
import { untrack } from "svelte";
import type { BluffManager } from "../manager.js";
import { RevealViewModel } from "../viewmodels/RevealViewModel.js";

const { manager }: { manager: BluffManager } = $props();

const vm = untrack(() => new RevealViewModel(manager));
</script>

<div class="reveal stack">
  <h2 class="round" tabindex="-1">{vm.roundLabel}</h2>
  <PhaseTimer clock={vm.clock} />

  {#if vm.confetti}
    <Confetti count={40} />
  {/if}

  {#if vm.perfectBluff}
    <span class="stamp" aria-hidden="true">PERFECT BLUFF</span>
  {/if}

  <ol class="choices">
    {#each vm.visibleChoices as choice (choice.id)}
      <li class="card" class:truth={choice.isTruth}>
        <span class="text">{choice.text}</span>
        <span class="meta">{`${choice.authorName} · ${choice.votes} ${plural(choice.votes, "vote")}`}</span>
        {#if choice.isTruth}<span class="chip chip--paper truth-stamp">THE TRUTH</span>{/if}
      </li>
    {/each}
  </ol>

  {#if vm.showPoints}
    <ul class="results">
      {#each vm.results as entry (entry.playerId)}
        <li>
          <span class="name">{entry.name}</span>
          <span class="pts">{`+${entry.roundPoints}`}</span>
          <span class="tag"
            >{entry.guessedTruth ? "guessed the truth" : `${entry.fooledCount} fooled`}</span
          >
        </li>
      {/each}
    </ul>
  {/if}

  <p class="sr-only" role="log" aria-live="polite" aria-atomic="true" aria-label="Reveal result">{vm.liveSummary}</p>
</div>

<style>
.reveal {
  gap: 1rem;
}

.round {
  margin: 0;
  font-size: inherit;
  opacity: 0.7;
}

.stamp {
  align-self: center;
  padding: 0.3rem 0.9rem;
  border: 3px solid var(--danger);
  border-radius: var(--radius-card);
  color: var(--danger);
  font-family: var(--font-display);
  font-size: var(--fs-2);
  letter-spacing: 0.08em;
  transform: rotate(2.5deg);
  opacity: 0.92;
}

.choices {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.6rem;
}

.card {
  position: relative;
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.7rem 0.9rem;
  border: var(--outline);
  border-radius: var(--radius-card);
  background: var(--white);
  box-shadow: var(--scrap-shadow);
}

.card::before {
  content: "";
  position: absolute;
  top: -11px;
  left: 50%;
  width: 72px;
  height: 18px;
  background: var(--tape-2);
  transform: translateX(-50%) rotate(-3deg);
  clip-path: polygon(0 8%, 4% 0, 8% 10%, 12% 0, 100% 0, 96% 50%, 100% 100%, 4% 100%, 0 90%, 3% 50%);
}

.truth {
  outline: 3px solid var(--color-2, #8ce0b1);
}

.truth-stamp {
  transform: rotate(-2deg);
}

.text {
  flex: 1;
}

.meta {
  opacity: 0.7;
  white-space: nowrap;
}

.results {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.4rem;
}

.results li {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}

.name {
  flex: 1;
}

.pts {
  font-weight: 700;
}

.tag {
  opacity: 0.7;
  white-space: nowrap;
}

@media (prefers-reduced-motion: no-preference) {
  .card {
    animation: reveal-card-in 0.35s ease-out both;
  }

  .stamp {
    animation: stamp-in 0.4s cubic-bezier(0.2, 0.9, 0.3, 1.4) both;
  }

  .results li {
    animation: points-in 0.3s ease-out both;
  }

  .results li:nth-child(2) {
    animation-delay: 0.12s;
  }

  .results li:nth-child(3) {
    animation-delay: 0.24s;
  }

  .results li:nth-child(4) {
    animation-delay: 0.36s;
  }

  .results li:nth-child(5) {
    animation-delay: 0.48s;
  }

  @keyframes reveal-card-in {
    from {
      opacity: 0;
      transform: translateY(0.7rem) rotate(-1.2deg);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }

  @keyframes stamp-in {
    from {
      opacity: 0;
      transform: rotate(2.5deg) scale(2);
    }
    to {
      opacity: 1;
      transform: rotate(2.5deg) scale(1);
    }
  }

  @keyframes points-in {
    from {
      opacity: 0;
      transform: translateX(-0.6rem);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }
}
</style>
