import "@fontsource/permanent-marker";
import "@fontsource/nunito";
import "@fontsource/nunito/700.css";
import "./app.css";
import { clientConfig, GameConnectionManager } from "@openparty/game-client";
import { mount } from "svelte";
import { META } from "../src/meta.js";
import { BluffState } from "../src/state.js";
import App from "./App.svelte";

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

mount(App, { target: document.getElementById("app") ?? document.body, props: { manager } });
void manager.resume();
