import { afterAll, expect, test } from "bun:test";
import { Secret } from "@unset-sh/server-kit";
import { createPictureCache, MAX_CACHED } from "./index.ts";

const KEY = "a".repeat(64);
const webp = new Uint8Array([...new TextEncoder().encode("RIFF"), 4, 0, 0, 0, ...new TextEncoder().encode("WEBP")]);
const objects = new Map<string, Uint8Array>();
const seen: string[] = [];
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: async (request) => {
    const url = new URL(request.url);
    const name = url.pathname.replace("/picture-cache/", "");
    seen.push(`${request.method} ${url.pathname} ${url.searchParams.has("X-Amz-Signature")}`);
    if (request.method === "PUT") {
      objects.set(name, new Uint8Array(await request.arrayBuffer()));
      return new Response(null, { status: 200 });
    }
    const body = objects.get(name);
    return body === undefined ? new Response(null, { status: 404 }) : new Response(body);
  },
});
afterAll(() => server.stop(true));

const errors: string[] = [];
const cache = (endpoint = `http://127.0.0.1:${server.port}`) =>
  createPictureCache({
    endpoint,
    accessKeyId: new Secret("local-only-picture-cache-writer"),
    secretAccessKey: new Secret("local-only-picture-cache-writer-secret"),
    fetch: (input, init) => fetch(input, init),
    onError: (operation) => errors.push(operation),
  });

test("a_webp_is_stored_with_a_signed_put_and_read_back_with_a_signed_get", async () => {
  seen.length = 0;
  await cache().put(KEY, webp);
  expect(await cache().get(KEY)).toEqual(webp);
  expect(seen).toEqual([`PUT /picture-cache/${KEY} true`, `GET /picture-cache/${KEY} true`]);
});

test("a_missing_key_is_a_miss_and_a_stored_file_that_is_not_a_webp_is_an_error", async () => {
  errors.length = 0;
  expect(await cache().get("b".repeat(64))).toBeNull();
  objects.set("c".repeat(64), new Uint8Array([1, 2, 3]));
  expect(await cache().get("c".repeat(64))).toBeNull();
  expect(errors).toEqual(["get"]);
});

test("a_bad_key_or_an_oversized_file_never_reaches_the_store", async () => {
  seen.length = 0;
  expect(await cache().get("../other-bucket/x")).toBeNull();
  await cache().put("../other-bucket/x", webp);
  await cache().put(KEY, new Uint8Array(MAX_CACHED + 1));
  expect(seen).toHaveLength(0);
});

test("an_unreachable_store_is_reported_and_answers_a_miss", async () => {
  errors.length = 0;
  const down = cache("http://127.0.0.1:1");
  expect(await down.get(KEY)).toBeNull();
  await down.put(KEY, webp);
  expect(errors).toEqual(["get", "put"]);
});
