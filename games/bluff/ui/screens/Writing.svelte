<script lang="ts">
import {
  ActionBar,
  DraftBox,
  HowToPlay,
  HowToPlayButton,
  PhaseTimer,
  ProgressStrip,
  ScreenTitle,
} from "@openparty/game-ui/components";
import { untrack } from "svelte";
import { ANSWER_MAX_LENGTH } from "../../src/actionNames.js";
import { createHowToPlay, howToPlaySteps } from "../howToPlay.js";
import type { BluffManager } from "../manager.js";
import { WritingViewModel } from "../viewmodels/WritingViewModel.js";

const { manager }: { manager: BluffManager } = $props();

const vm = untrack(() => new WritingViewModel(manager));
const howToPlay = untrack(() => createHowToPlay(manager));
const steps = $derived(howToPlaySteps(manager.state));
let text = $state("");
let lockedIn = $state("");

async function submit(): Promise<void> {
  const value = text.trim();
  if (value === "") return;
  const accepted = await vm.submit(value);
  if (accepted) {
    text = "";
    lockedIn = value;
  }
}
</script>

<div class="writing stack">
  <ScreenTitle title={vm.prompt || "…"} hint={vm.roundLabel} />
  {#if !manager.isSpectator}
    <p class="reminder">New to the game? <HowToPlayButton vm={howToPlay} /></p>
    <HowToPlay vm={howToPlay} {steps} />
  {/if}
  {#if vm.suddenDeath}
    <p class="sudden-death" role="status">Sudden death — one more round, only the contenders score</p>
  {/if}
  <PhaseTimer clock={vm.clock} />

  <ProgressStrip rows={vm.rows} label="Writers" />

  {#if manager.isSpectator}
    <p class="watching">Watch the fakes come in.</p>
  {:else if lockedIn || vm.myDone}
    {#if lockedIn}
      <div class="locked-in card taped">
        <p class="locked-label">Your fake is locked in</p>
        <p class="locked-fake hand">{lockedIn}</p>
        <p class="watching">Now wait for the others…</p>
      </div>
    {:else}
      <p class="watching">Your fake is in. Now wait for the others…</p>
    {/if}
  {:else}
    <p class="tip hand">{vm.tip}</p>
    <DraftBox
      value={text}
      label="Your answer"
      maxLength={ANSWER_MAX_LENGTH}
      remaining={ANSWER_MAX_LENGTH - text.length}
      oninput={(value) => {
        text = value;
      }}
      onsubmit={() => void submit()}
      placeholder="Write a fake answer…"
      rejection={vm.rejectionReason}
    />
    <ActionBar>
      <button
        type="button"
        class="btn btn--primary btn--big"
        disabled={text.trim().length === 0}
        onclick={() => void submit()}
      >
        Lock it in
      </button>
    </ActionBar>
  {/if}
</div>

<style>
.writing {
  gap: 1rem;
}

.reminder {
  margin: 0;
  color: var(--ink-soft);
  font-family: var(--font-hand);
  font-size: calc(var(--fs-3) * var(--scale, 1));
  text-align: center;
}

.reminder :global(.btn) {
  margin-left: 0.25rem;
}

.watching {
  margin: 0;
  opacity: 0.8;
}

.tip {
  margin: 0;
  color: var(--ink-soft);
  text-align: center;
}

.sudden-death {
  margin: 0;
  padding: 0.35rem 0.9rem;
  border: var(--outline);
  border-radius: var(--radius-pill);
  background: var(--danger);
  color: var(--white);
  font-family: var(--font-display);
  letter-spacing: 0.06em;
  text-align: center;
  text-transform: uppercase;
}

.locked-in {
  text-align: center;
}

.locked-label {
  margin: 0;
  color: var(--danger);
  font-family: var(--font-display);
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.locked-fake {
  margin: 0.6rem 0 0.4rem;
  font-size: calc(var(--fs-4) * var(--scale, 1));
  line-height: 1.3;
}

:global(main.tv .writing h1) {
  font-size: calc(var(--fs-6) * var(--scale, 1) * 1.35);
}
</style>
