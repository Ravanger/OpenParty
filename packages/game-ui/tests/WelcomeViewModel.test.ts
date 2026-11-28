import { connectedClient, type FetchStub, fakeFetch } from "@openparty/game-client/testing";
import {
  CLIENT_MESSAGES,
  CLOSE_CODES,
  ROOM_CODE_LENGTH,
  ROOM_CODE_MAX_LENGTH,
} from "@openparty/shared";
import { BaseGameState } from "@openparty/shared/schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WelcomeViewModel } from "../src/WelcomeViewModel.svelte.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const stubFetch = (reply: unknown): FetchStub => {
  const stub = fakeFetch(reply);
  vi.stubGlobal("fetch", stub.fetch);
  return stub;
};

const client = () => connectedClient({ stateClass: BaseGameState });

describe("WelcomeViewModel", () => {
  it("cleans a typed code to capital letters", () => {
    const vm = new WelcomeViewModel(client().manager);
    vm.setCode("ab1c-dxyz");
    expect(vm.code).toBe("ABCDXYZ");
    expect(vm.codeIsValid).toBe(true);
    vm.setCode("ab");
    expect(vm.codeIsValid).toBe(false);
  });

  it("hosts, and shows why it could not", async () => {
    const network = stubFetch(new Error("Server down"));
    const { manager } = client();
    manager.dispose();
    const vm = new WelcomeViewModel(manager);
    await vm.host();
    expect(vm.localError).toBe(CLIENT_MESSAGES.CONNECTION_LOST);
    expect(vm.localError).not.toContain("Server down");
    expect(network.urls.some((url) => url.includes("/matchmake/create/"))).toBe(true);
    vm.dismissError();
    expect(vm.localError).toBeUndefined();
  });

  it("joins with the typed code, and shows why it could not", async () => {
    const network = stubFetch({ error: "Game code not found" });
    const { manager } = client();
    manager.dispose();
    const vm = new WelcomeViewModel(manager);
    vm.setCode("wxyz");
    await vm.join();
    expect(network.urls).toEqual([expect.stringContaining("code=WXYZ")]);
    expect(vm.localError).toBe(CLIENT_MESSAGES.ROOM_NOT_FOUND);
    expect(manager.lastServerError).toBeUndefined();
  });

  it("shows a fixed message for a failure that is not an Error", async () => {
    stubFetch("plain failure");
    const { manager } = client();
    manager.dispose();
    const vm = new WelcomeViewModel(manager);
    vm.setCode("wxyz");
    await vm.join();
    expect(vm.localError).toBe(CLIENT_MESSAGES.CONNECTION_LOST);
  });

  it("explains a code that is too short without asking the network", async () => {
    const network = stubFetch({ error: "unused" });
    const { manager } = client();
    manager.dispose();
    const vm = new WelcomeViewModel(manager);
    vm.setCode("ab");
    await vm.join();
    expect(vm.localError).toBe(
      `Game code must be ${ROOM_CODE_LENGTH}-${ROOM_CODE_MAX_LENGTH} letters (A-Z)`,
    );
    expect(network.urls).toEqual([]);
  });

  it("shows the manager's refused-join message once, moving it out of the toast", async () => {
    const { manager } = client();
    vi.spyOn(manager, "join").mockImplementation(() => {
      manager.lastServerError = {
        code: CLOSE_CODES.ROOM_FULL.errorCode,
        message: CLOSE_CODES.ROOM_FULL.message,
      };
      return Promise.reject(new Error("Room is full: internal detail"));
    });
    const vm = new WelcomeViewModel(manager);
    vm.setCode("wxyz");
    await vm.join();
    expect(vm.localError).toBe(CLOSE_CODES.ROOM_FULL.message);
    expect(manager.lastServerError).toBeUndefined();
  });

  it("clears an earlier server error before a new attempt", async () => {
    const { manager } = client();
    manager.lastServerError = { code: "KICKED", message: "old" };
    vi.spyOn(manager, "join").mockRejectedValue(new Error("x"));
    const vm = new WelcomeViewModel(manager);
    vm.setCode("wxyz");
    await vm.join();
    expect(vm.localError).toBe(CLIENT_MESSAGES.CONNECTION_LOST);
  });

  it("explains a short code on watch without connecting", async () => {
    const { manager } = client();
    const watch = vi.spyOn(manager, "joinAsSpectator").mockResolvedValue();
    const vm = new WelcomeViewModel(manager);
    vm.setCode("ab");
    await vm.watch();
    expect(vm.localError).toBe(
      `Game code must be ${ROOM_CODE_LENGTH}-${ROOM_CODE_MAX_LENGTH} letters (A-Z)`,
    );
    expect(watch).not.toHaveBeenCalled();
  });

  it("is busy only while connecting", () => {
    const { manager } = client();
    const vm = new WelcomeViewModel(manager);
    expect(vm.busy).toBe(false);
    manager.status = "connecting";
    expect(vm.busy).toBe(true);
  });

  it("joins once from a share link", async () => {
    const network = stubFetch({ error: "Game code not found" });
    const { manager } = client();
    manager.dispose();
    const vm = new WelcomeViewModel(manager, "ABCD");
    await vm.autoJoinIfRequested();
    await vm.autoJoinIfRequested();
    expect(network.urls).toHaveLength(1);
    expect(vm.code).toBe("ABCD");
  });

  it("does nothing without a share link", async () => {
    const network = stubFetch({ error: "unused" });
    const { manager } = client();
    manager.dispose();
    await new WelcomeViewModel(manager).autoJoinIfRequested();
    expect(network.urls).toEqual([]);
  });

  it("watches the typed code as a spectator", async () => {
    const { manager } = client();
    const watch = vi
      .spyOn(manager, "joinAsSpectator")
      .mockRejectedValueOnce(new Error("No such room"));
    const vm = new WelcomeViewModel(manager);
    vm.setCode("wxyz");
    await vm.watch();
    expect(watch).toHaveBeenCalledWith("WXYZ");
    expect(vm.localError).toBe(CLIENT_MESSAGES.CONNECTION_LOST);
    watch.mockResolvedValueOnce();
    await vm.watch();
    expect(vm.localError).toBeUndefined();
  });

  it("watches once from a TV link, ahead of a share link", async () => {
    const { manager } = client();
    const watch = vi.spyOn(manager, "joinAsSpectator").mockResolvedValue();
    const join = vi.spyOn(manager, "join").mockResolvedValue();
    const vm = new WelcomeViewModel(manager, "AAAA", "BBBB");
    await vm.autoJoinIfRequested();
    await vm.autoJoinIfRequested();
    expect(watch).toHaveBeenCalledExactlyOnceWith("BBBB");
    expect(join).not.toHaveBeenCalled();
    expect(vm.code).toBe("BBBB");
  });
});
