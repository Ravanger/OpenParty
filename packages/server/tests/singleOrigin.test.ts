import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestServer, type TestServer, waitUntil } from "../src/testing/index.js";
import { GAMES, pid, stateOf } from "./support.js";

/** A raw request with an arbitrary method; fetch would refuse it. */
const rawRequest = (method: string, path: string): Promise<{ status: number; body: string }> =>
  new Promise((resolve, reject) => {
    const port = Number(t.endpoint.replace(/^ws:/, "http:").split(":").pop());
    const request = httpRequest({ host: "127.0.0.1", port, method, path }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        body += chunk;
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    request.on("error", reject);
    request.end();
  });

let root: string;
let t: TestServer;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "single-origin-"));
  const dist = join(root, "dist");
  await mkdir(dist);
  await writeFile(join(root, "secret.txt"), "secret");
  await writeFile(join(dist, "index.html"), "<h1>built client</h1>");
  await writeFile(join(dist, "app.js"), "console.log(1)");
  t = await bootTestServer({ games: GAMES, staticDir: dist });
});

afterAll(async () => {
  await t.shutdown();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const httpBase = (): string => t.endpoint.replace(/^ws:/, "http:");

describe("single-origin mode", () => {
  it("answers the code API on the game port", async () => {
    const response = await fetch(`${httpBase()}/api/resolve-code?code=ZZZZ`);
    expect(response.status).toBe(404);
    expect(await response.json()).toHaveProperty("error");
  });

  it("answers /healthz on the game port, outside the static tree", async () => {
    const response = await fetch(`${httpBase()}/healthz`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  });

  it("serves the built client on the game port", async () => {
    const response = await fetch(`${httpBase()}/`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(await response.text()).toContain("built client");
  });

  it("serves files from the static directory", async () => {
    const response = await fetch(`${httpBase()}/app.js`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/javascript");
  });

  it("accepts a WebSocket join through the normal client", async () => {
    const room = await t.createRoom("buzzer");
    const client = await t.join(room, { playerId: pid(1) });
    await waitUntil(
      () => stateOf(room).players.get(pid(1))?.isConnected === true,
      "the player to join",
    );
    client.leave();
  });

  it("refuses a method the Request constructor forbids", async () => {
    const response = await rawRequest("TRACE", "/api/resolve-code");
    expect(response.status).toBe(405);
    expect(JSON.parse(response.body)).toEqual({ error: "Method not allowed" });
  });

  it("refuses a path outside the static directory", async () => {
    const response = await fetch(`${httpBase()}/..%2Fsecret.txt`);
    expect(response.status).toBe(404);
  });

  it("answers a request target the URL parser rejects with 400, not a 500 stack trace", async () => {
    const response = await rawRequest("GET", "//");
    expect(response.status).toBe(400);
    expect(response.body).toBe("Bad Request");
  });
});
