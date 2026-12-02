import "@fontsource/permanent-marker";
import "@fontsource/nunito";
import "@fontsource/nunito/700.css";
import "./app.css";
import { clientConfig, GameConnectionManager } from "@openparty/game-client";
import { mountReplayIfRequested } from "@openparty/game-ui";
import { mount } from "svelte";
import { META } from "../src/meta.js";
import { BluffState } from "../src/state.js";
import App from "./App.svelte";
import ReplayApp from "./ReplayApp.svelte";

const target = document.getElementById("app") ?? document.body;

// `?replay` mounts the offline viewer: no manager, so no server connection is ever opened.
if (!mountReplayIfRequested(ReplayApp, target, {})) {
  const { resolveEndpoints } = clientConfig(import.meta.env);
  const { endpoint, apiPort, apiBase } = resolveEndpoints();
  const manager = new GameConnectionManager<BluffState>({
    endpoint,
    roomName: META.roomName,
    apiPort,
    ...(apiBase === undefined ? {} : { apiBase }),
    storagePrefix: "bluff",
    rootSchema: BluffState,
  });

  mount(App, { target, props: { manager } });
  void manager.resume();
}
