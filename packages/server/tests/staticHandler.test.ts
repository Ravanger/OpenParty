import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { serveStaticFile } from "../src/staticHandler.js";

let root: string;
let server: Server;
let port: number;
let open: ((file: string) => Readable) | undefined;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "static-handler-"));
  const dist = join(root, "dist");
  await mkdir(join(dist, "assets"), { recursive: true });
  await writeFile(join(dist, "index.html"), "<h1>home</h1>");
  await writeFile(join(dist, "app.js"), "console.log(1)");
  await writeFile(join(dist, "assets", "blob.bin"), "bin");
  await writeFile(join(root, "secret.txt"), "secret");
  open = undefined;
  server = createServer((req, res) => {
    void serveStaticFile(req.url ?? "/", join(root, "dist"), res, open ?? undefined);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no address");
  port = address.port;
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const get = (path: string): Promise<{ status: number; type: string | undefined; body: string }> =>
  new Promise((resolve, reject) => {
    request({ port, path, host: "127.0.0.1" }, (res) => {
      let body = "";
      res.on("data", (chunk) => {
        body += chunk;
      });
      res.on("end", () =>
        resolve({ status: res.statusCode ?? 0, type: res.headers["content-type"], body }),
      );
    })
      .on("error", reject)
      .end();
  });

describe("serveStaticFile", () => {
  it("serves files with their MIME type", async () => {
    expect(await get("/app.js")).toEqual({
      status: 200,
      type: "text/javascript; charset=utf-8",
      body: "console.log(1)",
    });
  });

  it("serves every known extension with its content type", async () => {
    const dist = join(root, "dist");
    const files: Array<[string, string]> = [
      ["page.css", "text/css; charset=utf-8"],
      ["data.json", "application/json"],
      ["app.js.map", "application/json"],
      ["icon.svg", "image/svg+xml"],
      ["logo.png", "image/png"],
      ["favicon.ico", "image/x-icon"],
      ["photo.jpg", "image/jpeg"],
      ["photo.jpeg", "image/jpeg"],
      ["photo.webp", "image/webp"],
      ["anim.gif", "image/gif"],
      ["track.mp3", "audio/mpeg"],
      ["track.ogg", "audio/ogg"],
      ["tone.wav", "audio/wav"],
      ["font.woff", "font/woff"],
      ["font.woff2", "font/woff2"],
      ["module.wasm", "application/wasm"],
      ["site.webmanifest", "application/manifest+json"],
      ["module.mjs", "text/javascript; charset=utf-8"],
      ["page.html", "text/html; charset=utf-8"],
    ];
    for (const [name, type] of files) {
      await writeFile(join(dist, name), "x");
      expect((await get(`/${name}`)).type).toBe(type);
    }
  });

  it("serves index.html for the root", async () => {
    const response = await get("/");
    expect(response.status).toBe(200);
    expect(response.type).toBe("text/html; charset=utf-8");
    expect(response.body).toBe("<h1>home</h1>");
  });

  it("falls back to a binary type for unknown extensions", async () => {
    expect((await get("/assets/blob.bin")).type).toBe("application/octet-stream");
  });

  it("answers 404 for a missing file and for a folder", async () => {
    expect((await get("/nope.js")).status).toBe(404);
    expect((await get("/assets")).status).toBe(404);
  });

  it("answers 404 for a path outside the directory", async () => {
    expect((await get("/..%2Fsecret.txt")).status).toBe(404);
  });

  it("answers 400 for a malformed URL", async () => {
    expect((await get("/%E0%A4%A")).status).toBe(400);
  });

  it("drops the connection when a file cannot be read", async () => {
    open = () =>
      new Readable({
        read() {
          this.destroy(new Error("disk gone"));
        },
      });
    await expect(
      new Promise<void>((resolve, reject) => {
        request({ port, path: "/app.js", host: "127.0.0.1" }, (res) => {
          res.on("error", () => resolve());
          res.on("close", () => resolve());
          res.resume();
        })
          .on("error", () => resolve())
          .end();
        setTimeout(() => reject(new Error("the connection stayed open")), 5000);
      }),
    ).resolves.toBeUndefined();
  });
});
