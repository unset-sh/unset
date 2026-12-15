import { afterAll, beforeEach, expect, test } from "bun:test";
import { Secret } from "@unset-sh/server-kit";
import { createMediaBucket } from "./index.ts";

const seen: string[] = [];
const deleted = (_path: string) => new Response(null, { status: 204 });
let answer = deleted;
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (request) => {
    const url = new URL(request.url);
    seen.push(`${request.method} ${url.pathname} ${url.searchParams.has("X-Amz-Signature")}`);
    return answer(url.pathname);
  },
});
afterAll(() => server.stop(true));
beforeEach(() => {
  seen.length = 0;
  answer = deleted;
});

const bucket = createMediaBucket({
  endpoint: `http://127.0.0.1:${server.port}`,
  accessKeyId: new Secret("local-only-synapse-media-deleter"),
  secretAccessKey: new Secret("local-only-synapse-media-deleter-secret"),
  fetch: (input, init) => fetch(input, init),
});
const KEYS = ["local_content/ab/cd/efghijklmnopqrstuvwx", "local_content/AB/CD/EFGHIJKLMNOPQRSTUVWX"];

test("each key gets one signed DELETE in the synapse-media bucket", async () => {
  expect(await bucket.delete(KEYS)).toBe(true);
  expect(seen).toEqual(KEYS.map((key) => `DELETE /synapse-media/${key} true`));
});

test("a key already gone (404) counts as deleted", async () => {
  answer = () => new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
  expect(await bucket.delete(KEYS)).toBe(true);
});

test("a refusal or an unreachable bucket is false, and stops at the first key", async () => {
  answer = () => new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 });
  expect(await bucket.delete(KEYS)).toBe(false);
  expect(seen).toHaveLength(1);
  const down = createMediaBucket({
    endpoint: "http://127.0.0.1:9",
    accessKeyId: new Secret("k"),
    secretAccessKey: new Secret("s"),
    fetch: () => Promise.reject(new Error("refused")),
  });
  expect(await down.delete(KEYS)).toBe(false);
});
