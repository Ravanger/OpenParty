/** A public URL a launcher hands out for one local port, plus the way to stop it. */
export interface PublicUrlHandle {
  /** The public `https://` URL guests open. */
  url: string;
  /** Stops the tunnel that produced the URL. */
  stop(): Promise<void> | void;
}

/** How a launcher opens one local port on the internet: start a public URL for it, stop it on exit. */
export interface PublicUrlProvider {
  /** The provider's name, used in `--online=<name>` and in refusal messages. */
  readonly name: string;
  /** Called when the provider's tunnel process dies after it started; the launcher wires this to its failure path. */
  onFailure?: (message: string) => void;
  /** Starts the tunnel for `localPort`. Resolves with the public URL and its stop; rejects with a readable error and leaves nothing running. */
  start(localPort: number): Promise<PublicUrlHandle>;
}
