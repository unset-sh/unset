// What each search is let ask SearXNG for (search.ts): the origin, the time, the size and the types of the answer.
import { expect, test } from "bun:test";
import type { GuardedRequest } from "../libs/egress/request.ts";
import type { Policy } from "../libs/egress/policies.ts";
import { wireSearch } from "./search.ts";

test("the web and what it can do are asked for as JSON of 1 MiB at most, a picture as a picture; each in 5 seconds", async () => {
  const asked: unknown[] = [];
  const { routes } = wireSearch({
    config: { SEARXNG_URL: "http://searxng:8080/" },
    guard: {
      request: async (policy: Policy, { url, timeoutMs, maxBytes, accept }: GuardedRequest) => {
        asked.push({ policy, path: new URL(url).pathname, timeoutMs, maxBytes, accept });
        return { status: 503, headers: new Headers(), body: new Uint8Array() };
      },
    },
  } as never);
  await routes.searchWeb("heron");
  await routes.searchCapabilities();
  await routes.searchMedia(`/image?url=${encodeURIComponent("https://example.com/a.png")}&h=${"a".repeat(64)}`);
  const policy = { name: "searxng", kind: "internal", origins: ["http://searxng:8080"] };
  const json = { policy, timeoutMs: 5_000, maxBytes: 1_048_576, accept: ["application/json"] };
  expect(asked).toEqual([
    { ...json, path: "/search" },
    { ...json, path: "/config" },
    {
      policy,
      path: "/image",
      timeoutMs: 5_000,
      maxBytes: 5_242_880,
      accept: ["image/jpeg", "image/png", "image/gif", "image/webp"],
    },
  ]);
});

test("without SearXNG nothing is asked, and a search says it is unavailable", async () => {
  const { routes } = wireSearch({ config: {} } as never);
  expect(await routes.searchWeb("heron")).toEqual({ ok: false, reason: "unavailable" });
  expect(await routes.searchCapabilities()).toMatchObject({ categories: [], media: false });
  expect(await routes.searchMedia("/image")).toEqual({ ok: false, reason: "unavailable" });
});
