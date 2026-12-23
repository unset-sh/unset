// Test support: request builders and response checks the route tests share.
import { expect } from "bun:test";
import type { internalApi } from "../../app.ts";

/** A browser nonce: 32 bytes, base64url. */
export const NONCE = `${"A".repeat(42)}Q`;

/** A picture upload's body is the picture's bytes; every other body is JSON. */
export const PICTURE = new Uint8Array([0xff, 0xd8, 0xff]);
export const requestBody = (body: unknown): { headers?: Record<string, string>; body?: Uint8Array | string } =>
  body === undefined
    ? {}
    : body instanceof Uint8Array
      ? { headers: { "content-type": "application/octet-stream" }, body }
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        };
export const get = (app: ReturnType<typeof internalApi>, path: string) =>
  app.handle(new Request(`http://backend${path}`));
export const problemOf = async (response: Response) => {
  expect(response.headers.get("content-type")).toBe("application/problem+json");
  return response.json();
};
export const post = (app: { handle: (r: Request) => Promise<Response> }, path: string, body: string, headers = {}) =>
  app.handle(
    new Request(`http://backend${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
    }),
  );
