import { describe, expect, it } from "vitest";
import {
  DEFAULT_PROVIDER,
  knownPublicUrlProviders,
  resolvePublicUrlProvider,
} from "../../src/providers/index.js";

describe("provider registry", () => {
  it("lists the built-in providers", () => {
    expect(knownPublicUrlProviders()).toEqual(["cloudflared"]);
    expect(DEFAULT_PROVIDER).toBe("cloudflared");
  });

  it("resolves a built-in provider by name", () => {
    const provider = resolvePublicUrlProvider("cloudflared");
    expect(provider.name).toBe("cloudflared");
  });

  it("throws a readable error listing the known names for an unknown one", () => {
    expect(() => resolvePublicUrlProvider("no-such-provider")).toThrow(
      /Unknown provider "no-such-provider".*cloudflared/s,
    );
  });
});
