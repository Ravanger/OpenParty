import { joinUrl } from "@openparty/client-utils";
import type { GameConnectionManager } from "@openparty/game-client";
import { KICK_PLAYER, START_GAME } from "@openparty/shared";
import type { BaseGameState } from "@openparty/shared/schema";
import { NameField } from "./NameField.svelte.js";
import { getStrings } from "./strings.js";

const LOOPBACK_HOSTNAMES = new Set(["localhost", "localhost.localdomain"]);

/**
 * True when an origin names a public address — anything that is not loopback, private-range
 * (RFC 1918, link-local) or a `.local` hostname. An unparseable origin is not public.
 */
const isPublicOrigin = (origin: string): boolean => {
  let hostname: string;
  try {
    hostname = new URL(origin).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (hostname === "") return false;
  hostname = hostname.replace(/^\[|\]$/g, "");
  if (hostname === "::1" || LOOPBACK_HOSTNAMES.has(hostname)) return false;
  if (hostname.endsWith(".local")) return false;
  const parts = hostname.split(".");
  if (parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) {
    const a = Number(parts[0]);
    const b = Number(parts[1]);
    if (a === 127 || a === 10) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 169 && b === 254) return false;
  }
  return true;
};

/** A seat as the waiting room lists it. */
export interface LobbyPlayer {
  id: string;
  name: string;
  isHost: boolean;
  isReady: boolean;
  isConnected: boolean;
  isMe: boolean;
}

const defaultLocation = (): { origin: string; pathname: string } => ({
  origin: window.location.origin,
  pathname: window.location.pathname,
});

const defaultClipboard = {
  writeText: (text: string) => navigator.clipboard.writeText(text),
};

/** The lobby screen: roster, room code and share link, name entry, kicking and starting the game. */
export class WaitingRoomViewModel<TState extends BaseGameState> {
  kickCandidate = $state<string | undefined>(undefined);
  /** The outcome of the last room-code copy; `"copied"` returns to `"idle"` after 2000 ms, `"failed"` stays until the next attempt. */
  copyState = $state<"idle" | "copied" | "failed">("idle");
  /** The outcome of the last share-link copy; same timing rules as `copyState`. */
  linkCopyState = $state<"idle" | "copied" | "failed">("idle");
  readonly nameField: NameField<TState>;
  /** Decided once, so the name card does not jump away while its owner is typing. */
  readonly nameFirst: boolean;
  private readonly location: () => { origin: string; pathname: string };
  private readonly clipboard: { writeText(text: string): Promise<void> };
  private copyResetTimer: ReturnType<typeof setTimeout> | undefined;
  private linkCopyResetTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * @param manager The connection this lobby belongs to.
   * @param browser Browser access for the share link and copy button; defaults to the page's
   * `window.location` and `navigator.clipboard`, read lazily, so non-browser hosts can inject their own.
   */
  constructor(
    private readonly manager: GameConnectionManager<TState>,
    browser: {
      location?: () => { origin: string; pathname: string };
      clipboard?: { writeText(text: string): Promise<void> };
    } = {},
  ) {
    this.nameField = new NameField(manager);
    this.nameFirst = this.needsName;
    this.location = browser.location ?? defaultLocation;
    this.clipboard = browser.clipboard ?? defaultClipboard;
  }

  /** True while this client's seat has not yet been named. */
  get needsName(): boolean {
    return this.manager.me()?.isReady === false;
  }

  /** True when the room code and share link should be shown: for the host and spectators. */
  get showJoinInfo(): boolean {
    return this.isHost || this.isSpectator;
  }

  /** True for a named non-host player, who waits for the host to start. */
  get showWaitingPanel(): boolean {
    return !this.isHost && !this.isSpectator && !this.needsName;
  }

  /** The name as typed so far. */
  get draftName(): string {
    return this.nameField.draft;
  }

  /** The server's lobby notice; empty when there is none. */
  get notice(): string {
    return this.manager.state?.notice ?? "";
  }

  /** The room's join code, or an empty string before the state has synced. */
  get roomCode(): string {
    return this.manager.roomCode ?? "";
  }

  /** Every seat in the room, in state order. */
  get players(): LobbyPlayer[] {
    return [...(this.manager.state?.players.values() ?? [])].map((seat) => ({
      id: seat.id,
      name: seat.name,
      isHost: seat.role === "host",
      isReady: seat.isReady,
      isConnected: seat.isConnected,
      isMe: seat.id === this.manager.playerId,
    }));
  }

  /** The fewest players the game needs to start; 0 before the state has synced. */
  get minPlayers(): number {
    return this.manager.state?.minPlayers ?? 0;
  }

  /** The most players the room admits; 0 before the state has synced. */
  get maxPlayers(): number {
    return this.manager.state?.maxPlayers ?? 0;
  }

  /** How many seats are both named and connected. */
  get readyCount(): number {
    return this.players.filter((p) => p.isReady && p.isConnected).length;
  }

  /** True while in the room without a seat. */
  get isSpectator(): boolean {
    return this.manager.isSpectator;
  }

  /** How many spectators are watching. */
  get spectatorCount(): number {
    return this.manager.state?.spectatorCount ?? 0;
  }

  /** True when this client's seat holds the host role. */
  get isHost(): boolean {
    return this.manager.isHost;
  }

  /** True for the host when the server reports the game can start. */
  get canStart(): boolean {
    return this.isHost && Boolean(this.manager.state?.canStart);
  }

  /** A link to this page that joins the room. */
  get shareUrl(): string {
    const { origin, pathname } = this.location();
    return joinUrl(`${origin}${pathname}`, this.roomCode);
  }

  /** True when the page is served from a public address; false for loopback, private-range and `.local` origins. */
  get isOnline(): boolean {
    return isPublicOrigin(this.location().origin);
  }

  /** True for the host and any seat other than their own. */
  canKick(player: LobbyPlayer): boolean {
    return this.isHost && !player.isMe;
  }

  /** Asks the host to confirm kicking this player. */
  askKick(playerId: string): void {
    this.kickCandidate = playerId;
  }

  /** Withdraws the kick confirmation. */
  cancelKick(): void {
    this.kickCandidate = undefined;
  }

  /** Sends `KICK_PLAYER` for the pending candidate; does nothing unless this client is the host. */
  async confirmKick(): Promise<void> {
    const playerId = this.kickCandidate;
    this.kickCandidate = undefined;
    if (playerId && this.isHost) await this.manager.sendAction(KICK_PLAYER, { playerId });
  }

  /** Updates the name draft, which is sent to the server after a short debounce. */
  setName(value: string): void {
    this.nameField.set(value);
  }

  /** Leaves the room. */
  async leave(): Promise<void> {
    await this.manager.leave();
  }

  /** Sends `START_GAME`; does nothing unless `canStart`. */
  async start(): Promise<void> {
    if (this.canStart) await this.manager.sendAction(START_GAME);
  }

  /** Copies the room code to the clipboard and reports the outcome in `copyState`; a denied or missing clipboard marks it failed. */
  async copyCode(): Promise<void> {
    try {
      await this.clipboard.writeText(this.roomCode);
      if (this.copyResetTimer !== undefined) clearTimeout(this.copyResetTimer);
      this.copyResetTimer = setTimeout(() => {
        this.copyResetTimer = undefined;
        // A failed copy in the meantime must not be cleared by an older success.
        if (this.copyState === "copied") this.copyState = "idle";
      }, 2000);
      this.copyState = "copied";
    } catch {
      // Clipboard access can be denied or unavailable on insecure origins; the code is on screen anyway.
      this.copyState = "failed";
    }
  }

  /** What the copy status line shows: empty while idle, else the table's copied or failed text. */
  get copyStatusText(): string {
    if (this.copyState === "copied") return getStrings().codeCopied;
    if (this.copyState === "failed") return getStrings().codeCopyFailed;
    return "";
  }

  /** Copies the share URL to the clipboard and reports the outcome in `linkCopyState`; a denied or missing clipboard marks it failed. */
  async copyLink(): Promise<void> {
    try {
      await this.clipboard.writeText(this.shareUrl);
      if (this.linkCopyResetTimer !== undefined) clearTimeout(this.linkCopyResetTimer);
      this.linkCopyResetTimer = setTimeout(() => {
        this.linkCopyResetTimer = undefined;
        // A failed copy in the meantime must not be cleared by an older success.
        if (this.linkCopyState === "copied") this.linkCopyState = "idle";
      }, 2000);
      this.linkCopyState = "copied";
    } catch {
      // Clipboard access can be denied or unavailable on insecure origins; the link is on screen anyway.
      this.linkCopyState = "failed";
    }
  }

  /** What the link copy status line shows: empty while idle, else the table's copied or failed text. */
  get linkCopyStatusText(): string {
    if (this.linkCopyState === "copied") return getStrings().codeCopied;
    if (this.linkCopyState === "failed") return getStrings().linkCopyFailed;
    return "";
  }

  /** Cancels the name field's pending rename and the pending copy-status resets. */
  destroy(): void {
    if (this.copyResetTimer !== undefined) clearTimeout(this.copyResetTimer);
    this.copyResetTimer = undefined;
    if (this.linkCopyResetTimer !== undefined) clearTimeout(this.linkCopyResetTimer);
    this.linkCopyResetTimer = undefined;
    this.nameField.destroy();
  }
}
