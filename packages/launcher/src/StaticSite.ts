import { createReadStream } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import type { Readable } from "node:stream";
import { serveStaticFile } from "@openparty/server";

/** Serves a built client directory over HTTP on one port. */
export class StaticSite {
  private server: Server | undefined;

  /** `open` reads a file; `fs.createReadStream` when omitted. */
  constructor(private readonly open: (file: string) => Readable = createReadStream) {}

  /** Resolves once `dir` is served on `port`; rejects when the port is taken. */
  async serve(dir: string, port: number): Promise<void> {
    if (this.server) throw new Error("already serving");
    const root = resolve(dir);
    const server = createServer((req, res) => this.respond(root, `${req.url}`, res));
    await new Promise<void>((done, reject) => {
      server.once("error", reject);
      server.listen(port, done);
    });
    this.server = server;
  }

  /** Stops serving and drops open connections; does nothing when not serving. */
  async close(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (!server) return;
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }

  private async respond(root: string, url: string, res: ServerResponse): Promise<void> {
    await serveStaticFile(url, root, res, this.open);
  }
}
