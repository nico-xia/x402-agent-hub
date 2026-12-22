import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { loadHubConfig, type HubConfig } from "./config.ts";
import {
  CORS_HEADERS,
  createHubHandler,
  handleHubFetchRequest,
  MAX_JSON_BODY_BYTES,
  type CreateHubHandlerOptions
} from "./hub-handler.ts";

export { createHubHandler, handleHubFetchRequest };
export type CreateHubServerOptions = CreateHubHandlerOptions;

function readRequestBody(req: IncomingMessage, maxBytes = MAX_JSON_BODY_BYTES): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;

    req.on("data", (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > maxBytes) {
        done = true;
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks));
    });
    req.on("error", (err) => {
      if (done) return;
      done = true;
      reject(err);
    });
  });
}

function resolveNodeBaseUrl(req: IncomingMessage, config: HubConfig): string {
  const host = req.headers.host;
  if (!host) return config.publicBaseUrl;
  const proto = (req.headers["x-forwarded-proto"] as string | undefined)?.split(",")[0]?.trim() || "http";
  return `${proto}://${host}`;
}

function toWebHeaders(req: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      headers.set(key, value.join(", "));
    } else {
      headers.set(key, value);
    }
  }
  return headers;
}

async function sendWebResponse(res: ServerResponse, response: Response): Promise<void> {
  const headersObj: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headersObj[key] = value;
  });
  res.writeHead(response.status, headersObj);
  if (!response.body) {
    res.end();
    return;
  }
  const buf = Buffer.from(await response.arrayBuffer());
  res.end(buf);
}

export function createHubServer(options: CreateHubServerOptions = {}): http.Server {
  const config = options.config ?? loadHubConfig();
  const fetchHandler = createHubHandler({ ...options, config });

  return http.createServer(async (req, res) => {
    try {
      const method = req.method || "GET";
      const baseUrl = resolveNodeBaseUrl(req, config);
      const url = new URL(req.url || "/", baseUrl);
      const headers = toWebHeaders(req);

      let body: Uint8Array | undefined;
      if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
        try {
          const buf = await readRequestBody(req, MAX_JSON_BODY_BYTES);
          if (buf.length > 0) {
            body = buf;
          }
        } catch (err) {
          const status = err instanceof Error && err.message === "Payload too large" ? 413 : 400;
          res.writeHead(status, {
            "Content-Type": "application/json; charset=utf-8",
            "X-Content-Type-Options": "nosniff",
            ...CORS_HEADERS
          });
          res.end(
            JSON.stringify(
              {
                error: err instanceof Error ? err.message : "Failed to read body"
              },
              null,
              2
            )
          );
          return;
        }
      }

      const webRequest = new Request(url, {
        method,
        headers,
        ...(body ? { body } : {})
      });

      const response = await fetchHandler(webRequest);
      await sendWebResponse(res, response);
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, {
          "Content-Type": "application/json; charset=utf-8",
          ...CORS_HEADERS
        });
      }
      res.end(
        JSON.stringify(
          {
            error: "Internal Server Error",
            message: err instanceof Error ? err.message : String(err)
          },
          null,
          2
        )
      );
    }
  });
}
