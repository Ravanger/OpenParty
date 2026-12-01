<script lang="ts">
import { plural } from "@openparty/game-ui";
import { ChoiceBoard, PhaseTimer, ScreenTitle } from "@openparty/game-ui/components";
import { untrack } from "svelte";
import type { BluffManager } from "../manager.js";
import { VotingViewModel } from "../viewmodels/VotingViewModel.svelte.js";

const { manager }: { manager: BluffManager } = $props();

const vm = untrack(() => new VotingViewModel(manager));

/** A stable per-option tilt bucket: the same option id always gets the same angle (-2..2). */
function tiltBucket(id: string): number {
  const hash = [...id].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) | 0, 0);
  return Math.abs(hash) % 5 - 2;
}

const meterPct = $derived(
  vm.votesExpected > 0 ? Math.round((vm.votesCast / vm.votesExpected) * 100) : 0,
);
</script>

<div class="voting stack">
  <ScreenTitle title={vm.prompt || "…"} hint={vm.roundLabel} />
  <PhaseTimer clock={vm.clock} />

  {#if manager.isSpectator}
    <p class="watching">Watch the votes land.</p>
    <ol class="tv-grid" aria-label="Options">
      {#each vm.choices as choice (choice.id)}
        <li class="tv-card" data-tilt={tiltBucket(choice.id)}>
          <span class="tv-badge" aria-hidden="true">{choice.label}</span>
          <span class="tv-words">{choice.text}</span>
        </li>
      {/each}
    </ol>
    <div
      class="meter"
      role="progressbar"
      aria-label="Votes in"
      aria-valuemin={0}
      aria-valuemax={vm.votesExpected}
      aria-valuenow={vm.votesCast}
    >
      <div class="meter-fill" style:width={`${meterPct}%`}></div>
    </div>
    <p class="meter-label" role="status">{`${vm.votesCast}/${vm.votesExpected} ${plural(vm.votesExpected, "vote")} in`}</p>
  {:else}
    <ChoiceBoard choices={vm.choices} canVote={!vm.voted} onvote={(id) => void vm.vote(id)} />
    {#if vm.voted}
      <p class="locked-in" role="status">Your vote is locked in.</p>
    {/if}
    <p class="progress" role="status">{`${vm.votesCast}/${vm.votesExpected} ${plural(vm.votesExpected, "vote")} in`}</p>
  {/if}
</div>

<style>
.voting {
  gap: 1rem;
}

/* Tape on every phone card (the shared ChoiceBoard renders the buttons). */
:global(.voting .board .answer::before) {
  content: "";
  position: absolute;
  top: -11px;
  left: 50%;
  width: 80px;
  height: 20px;
  background: var(--tape-2);
  transform: translateX(-50%) rotate(-3deg);
  clip-path: polygon(0 8%, 4% 0, 8% 10%, 12% 0, 100% 0, 96% 50%, 100% 100%, 4% 100%, 0 90%, 3% 50%);
}

.tv-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr));
  gap: 1.6rem;
  margin: 0.4rem 0 0;
  padding: 0;
  list-style: none;
}

.tv-card {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 7rem;
  padding: 1.2rem 1.4rem;
  border: var(--outline);
  border-radius: var(--radius-card);
  background: var(--white);
  box-shadow: var(--scrap-shadow);
  transform: rotate(var(--tilt, 0deg));
}

.tv-card[data-tilt="-2"] {
  --tilt: -1.6deg;
}

.tv-card[data-tilt="-1"] {
  --tilt: -0.8deg;
}

.tv-card[data-tilt="0"] {
  --tilt: 0deg;
}

.tv-card[data-tilt="1"] {
  --tilt: 0.8deg;
}

.tv-card[data-tilt="2"] {
  --tilt: 1.6deg;
}

.tv-card::before {
  content: "";
  position: absolute;
  top: -12px;
  left: 50%;
  width: 90px;
  height: 24px;
  background: var(--tape-2);
  transform: translateX(-50%) rotate(-3deg);
  clip-path: polygon(0 8%, 4% 0, 8% 10%, 12% 0, 100% 0, 96% 50%, 100% 100%, 4% 100%, 0 90%, 3% 50%);
}

.tv-badge {
  position: absolute;
  top: -0.9rem;
  left: -0.5rem;
  display: grid;
  place-items: center;
  width: 2.1rem;
  height: 2.1rem;
  border: var(--outline);
  border-radius: 50%;
  background: var(--color-3);
  color: var(--ink);
  font-family: var(--font-display);
  font-size: var(--fs-3);
  z-index: 1;
}

.tv-words {
  font-size: calc(var(--fs-5) * var(--scale, 1));
  line-height: 1.25;
  text-align: center;
  overflow-wrap: anywhere;
}

.meter {
  height: 1.4rem;
  border: var(--outline);
  border-radius: 999px;
  background: var(--white);
  overflow: hidden;
  margin-top: 0.4rem;
}

.meter-fill {
  height: 100%;
  background: var(--color-1);
}

.meter-label {
  margin: 0.5rem 0 0;
  font-family: var(--font-display);
  font-size: var(--fs-4);
  letter-spacing: 0.04em;
  text-align: center;
  color: var(--ink-soft);
}

.locked-in {
  margin: 0.25rem 0 0;
  font-family: var(--font-display);
  letter-spacing: 0.04em;
  text-align: center;
  color: var(--ink-soft);
}

.progress {
  margin: 0;
  font-size: 1.2rem;
  font-weight: 700;
}

.watching {
  margin: 0;
  opacity: 0.8;
  text-align: center;
}
</style>
