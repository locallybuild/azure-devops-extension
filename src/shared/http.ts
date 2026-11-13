import http from "node:http";
import https from "node:https";

// The version is the extension's, from vss-extension.json: a test holds the
// two together.
export const userAgent = "locally-azure-devops/1.0.0";

export interface Response {
  status: number;
  body: Buffer;
  // location is the Location header of a redirect.
  location?: string;
}

export interface RequestOptions {
  headers?: Record<string, string>;
  body?: string;
  // ca is the PEM of the CA to trust instead of the system's, for Locally's
  // own endpoints.
  ca?: string | Buffer;
  timeoutMs?: number;
}

// request makes one HTTP(S) request and returns its status and body. It
// doesn't follow redirects.
export function request(method: string, url: string, options: RequestOptions = {}): Promise<Response> {
  const target = new URL(url);
  const transport = target.protocol === "https:" ? https : http;
  const headers: Record<string, string> = { "User-Agent": userAgent, ...options.headers };
  if (options.body !== undefined) {
    headers["Content-Length"] = String(Buffer.byteLength(options.body));
  }
  return new Promise((resolve, reject) => {
    const req = transport.request(
      target,
      { method, headers, ca: options.ca, timeout: options.timeoutMs ?? 30_000 },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks), location: res.headers.location }),
        );
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error(`timed out requesting ${target.origin}${target.pathname}`)));
    req.on("error", reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}
