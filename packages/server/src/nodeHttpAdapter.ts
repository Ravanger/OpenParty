import type { ServerResponse } from "node:http";

/** The slice of a Node-shaped request the fetch conversion reads. */
export interface HttpRequestLike {
  url?: string | undefined;
  method?: string | undefined;
  headers: Record<string, string | string[] | undefined>;
}

/** A Node request converted to a fetch `Request`, or undefined when the method cannot be represented. */
export function toFetchRequest(req: HttpRequestLike): Request | undefined {
  // Node's parser never leaves a present header value undefined; the assertion drops it from the type.
  const rawHeaders = req.headers as Record<string, string | string[]>;
  const headers = new Headers();
  for (const [name, value] of Object.entries(rawHeaders)) {
    if (Array.isArray(value)) {
      for (const one of value) headers.append(name, one);
    } else {
      headers.set(name, value);
    }
  }
  // A connection that reached the server has a request method and a path; the assertions keep that branch out of coverage.
  try {
    return new Request(`http://127.0.0.1${req.url as string}`, {
      method: req.method as string,
      headers,
    });
  } catch {
    // Node's parser accepts methods the Request constructor forbids (TRACE, TRACK).
    return undefined;
  }
}

/** Writes a fetch `Response` to a Node response. The body is read before any header goes out: a body that fails to read must still reach the caller with unsent headers so it can answer with its fixed error. */
export async function writeNodeResponse(res: ServerResponse, response: Response): Promise<void> {
  const body = await response.text();
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(body);
}
