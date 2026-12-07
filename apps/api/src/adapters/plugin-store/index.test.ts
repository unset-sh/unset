import { afterAll, expect, test } from "bun:test";
import { Secret } from "@unset-sh/server-kit";
import { createPackageStore, MAX_FILE } from "./index.ts";

const sha = (bytes: string | Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
const objects = new Map<string, string | Uint8Array>();
const seen: string[] = [];
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (request) => {
    const url = new URL(request.url);
    seen.push(`${request.method} ${url.pathname} ${url.searchParams.has("X-Amz-Signature")}`);
    const body = objects.get(url.pathname.replace("/plugin-packages/", ""));
    return body === undefined ? new Response(null, { status: 404 }) : new Response(body);
  },
});
afterAll(() => server.stop(true));

const store = () =>
  createPackageStore({
    endpoint: `http://127.0.0.1:${server.port}`,
    accessKeyId: new Secret("local-only-plugin-packages-reader"),
    secretAccessKey: new Secret("local-only-plugin-packages-reader-secret"),
    fetch: (input, init) => fetch(input, init),
  });

test("reads a file by its hash with one signed GET, and keeps it", async () => {
  const text = "export default () => 1;";
  objects.set(sha(text), text);
  seen.length = 0;
  const packages = store();
  expect(await packages.file(sha(text))).toBe(text);
  expect(await packages.file(sha(text))).toBe(text);
  expect(seen).toEqual([`GET /plugin-packages/${sha(text)} true`]);
});

test("refuses bytes that do not hash to their name, a file past the limit, and a name that is not a hash", async () => {
  objects.set(sha("real"), "swapped");
  const big = new Uint8Array(MAX_FILE + 1);
  objects.set(sha(big), big);
  seen.length = 0;
  const packages = store();
  expect(await packages.file(sha("real"))).toBeNull();
  expect(await packages.file(sha(big))).toBeNull();
  expect(await packages.file("../other-bucket/key")).toBeNull();
  expect(await packages.file(sha("missing"))).toBeNull();
  expect(seen).toHaveLength(3);
});

test("an unreachable store answers null", async () => {
  const down = createPackageStore({
    endpoint: "http://127.0.0.1:1",
    accessKeyId: new Secret("a"),
    secretAccessKey: new Secret("b"),
    fetch: (input, init) => fetch(input, init),
  });
  expect(await down.file(sha("x"))).toBeNull();
});
