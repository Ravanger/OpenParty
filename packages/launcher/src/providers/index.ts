import type { PublicUrlProvider } from "../PublicUrlProvider.js";
import { CloudflaredProvider } from "./cloudflared.js";
import { LocalhostRunProvider } from "./sshTunnel.js";
import { TailscaleFunnelProvider } from "./tailscaleFunnel.js";

/** The provider a bare `--online` uses. */
export const DEFAULT_PROVIDER = "cloudflared";

const registry: Record<string, () => PublicUrlProvider> = {
  cloudflared: () => new CloudflaredProvider(),
  "localhost-run": () => new LocalhostRunProvider(),
  "tailscale-funnel": () => new TailscaleFunnelProvider(),
};

/** The names of the public-URL providers this version of the launcher carries. */
export const knownPublicUrlProviders = (): string[] => Object.keys(registry);

/** Resolves a provider by name, throwing a readable error that lists the known names for an unknown one. */
export const resolvePublicUrlProvider = (name: string): PublicUrlProvider => {
  const make = registry[name];
  if (make === undefined) {
    throw new Error(`Unknown provider "${name}". Known: ${knownPublicUrlProviders().join(", ")}`);
  }
  return make();
};
