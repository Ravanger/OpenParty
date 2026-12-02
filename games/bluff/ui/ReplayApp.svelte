<script lang="ts">
import { ReplayViewer } from "@openparty/game-ui/components";
import { BluffState } from "../src/state.js";
import { PHASE_SCREENS } from "./screens/index.js";
</script>

<ReplayViewer screens={PHASE_SCREENS} stateClass={BluffState} title="Bluff replay" />
