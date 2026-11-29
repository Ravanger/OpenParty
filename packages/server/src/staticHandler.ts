import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { pipeline, type Readable, type Writable } from "node:stream";
import type { ApiRequestInfo } from "./api/createApiHandler.js";
import type { ExpressApp, ExpressRequest, ExpressResponse } from "./createGameServer.js";
import { toFetchRequest, writeNodeResponse } from "./nodeHttpAdapter.js";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json",
};

/** The response object a static file is served to: Node's `ServerResponse`, the Express `res` of a transport's express app, or their Bun equivalents. */
export type StaticFileResponse = Writable & {
  writeHead(status: number, headers?: Record<string, string>): unknown;
};

/**
 * Serves the static file behind `url` from `root`: `index.html` at the root, the file's own MIME type for
 * everything else, 404 for a missing file or a folder, 400 for a malformed URL, and 404 for any path
 * that resolves outside the directory. Files are streamed; a file that cannot be read drops the
 * connection. `open` is a test seam (`createReadStream` when omitted).
 */
export async function serveStaticFile(
  url: string,
  root: string,
  res: StaticFileResponse,
  open: (file: string) => Readable = createReadStream,
): Promise<void> {
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(url, "http://localhost").pathname);
  } catch {
    res.writeHead(400);
    res.end("Bad Request");
    return;
  }
  const dir = resolve(root);
  const file = resolve(dir, `.${pathname === "/" ? "/index.html" : pathname}`);
  const info = file.startsWith(dir + sep) ? await stat(file).catch(() => undefined) : undefined;
  if (!info?.isFile()) {
    res.writeHead(404);
    res.end("Not Found");
    return;
  }
  res.writeHead(200, { "Content-Type": MIME[extname(file)] ?? "application/octet-stream" });
  pipeline(open(file), res, () => {});
}

/**
 * Registers the code API and the static files of `root` on the transport's express app: every request
 * under `/api/` — or the `/healthz` probe — goes to `apiHandler`, everything else is served from `root`
 * (a built client's `dist`).
 * Matchmake routes are answered before this app runs, and the catch-all `use` keeps the router's
 * default root route from claiming `/`, so the static handler serves `index.html` at the root. A request
 * target the URL parser rejects (such as `//`) gets the same 400 as a malformed static URL — it is never
 * thrown into the transport, whose default error page would send the stack trace to the caller.
 */
export function mountStaticAndApi(
  app: ExpressApp,
  apiHandler: (req: Request, info?: ApiRequestInfo) => Response,
  root: string,
): void {
  app.use(async (req: ExpressRequest, res: ExpressResponse) => {
    let pathname: string;
    try {
      pathname = new URL(req.url, "http://localhost").pathname;
    } catch {
      await serveStaticFile(req.url, root, res);
      return;
    }
    if (pathname === "/healthz" || pathname === "/api" || pathname.startsWith("/api/")) {
      const request = toFetchRequest(req);
      if (request === undefined) {
        res.writeHead(405, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Method not allowed" }));
        return;
      }
      const response = apiHandler(request, { remoteAddress: req.socket.remoteAddress });
      await writeNodeResponse(res, response);
      return;
    }
    await serveStaticFile(req.url, root, res);
  });
}
