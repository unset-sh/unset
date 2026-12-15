import { afterAll, beforeEach, expect, test } from "bun:test";
import { Secret } from "@unset-sh/server-kit";
import { parseDid, type Did } from "../../domains/identity/index.ts";
import { guardedFetch } from "../egress/library-fetch.ts";
import { fakeResolver, loopbackDial } from "../egress/remote.fake.ts";
import { createNetGuardWith } from "../egress/request.ts";
import { createPluginData, pluginDataPolicy } from "./index.ts";

const stored = new Map<string, string>();
const seen: string[] = [];
let down = false;
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: async (request) => {
    const url = new URL(request.url);
    seen.push(`${request.method} ${url.pathname} ${url.searchParams.has("X-Amz-Signature")}`);
    if (down) return new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 });
    if (request.method === "PUT") stored.set(url.pathname, await request.text());
    if (request.method === "DELETE") stored.delete(url.pathname);
    if (request.method !== "GET") return new Response(null, { status: request.method === "PUT" ? 200 : 204 });
    const body = stored.get(url.pathname);
    return body === undefined
      ? new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 })
      : new Response(body);
  },
});
afterAll(() => server.stop(true));
beforeEach(() => {
  stored.clear();
  seen.length = 0;
  down = false;
});

const data = createPluginData({
  endpoint: `http://127.0.0.1:${server.port}`,
  accessKeyId: new Secret("local-only-plugin-data"),
  secretAccessKey: new Secret("local-only-plugin-data-secret"),
  fetch: (input, init) => fetch(input, init),
});
const ALICE = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const OBJECT = "/plugin-data/notes/did%253Aplc%253Aaaaaaaaaaaaaaaaaaaaaaaaa.json";

test("a member's values live in one signed object under the plugin's prefix, and `{}` deletes it", async () => {
  expect(await data.read(ALICE, "notes")).toEqual({});
  await data.write(ALICE, "notes", { cursor: { at: 3 } });
  expect(await data.read(ALICE, "notes")).toEqual({ cursor: { at: 3 } });
  expect(await data.read(ALICE, "other")).toEqual({});
  await data.write(ALICE, "notes", {});
  expect(await data.read(ALICE, "notes")).toEqual({});
  expect(seen.slice(0, 3)).toEqual([`GET ${OBJECT} true`, `PUT ${OBJECT} true`, `GET ${OBJECT} true`]);
  expect(seen).toContain(`DELETE ${OBJECT} true`);
});

test("a refusal, or an object that is not values, throws", async () => {
  stored.set(OBJECT, "[1]");
  await expect(data.read(ALICE, "notes")).rejects.toThrow();
  down = true;
  await expect(data.read(ALICE, "notes")).rejects.toThrow();
  await expect(data.write(ALICE, "notes", { a: {} })).rejects.toThrow();
  await expect(data.write(ALICE, "notes", {})).rejects.toThrow();
});

test("through the egress guard with its own policy, the store can be read, written and deleted", async () => {
  const endpoint = `http://127.0.0.1:${server.port}`;
  const guard = createNetGuardWith(
    { internalHosts: [], allowLoopback: true, commit: "c".repeat(40) },
    { lookup: fakeResolver({}).lookup, ...loopbackDial(Number(server.port)).hooks },
  );
  const guarded = createPluginData({
    endpoint,
    accessKeyId: new Secret("local-only-plugin-data"),
    secretAccessKey: new Secret("local-only-plugin-data-secret"),
    fetch: guardedFetch(guard, pluginDataPolicy(endpoint)),
  });
  await guarded.write(ALICE, "guarded", { a: {} });
  expect(await guarded.read(ALICE, "guarded")).toEqual({ a: {} });
  await guarded.write(ALICE, "guarded", {});
  expect(await guarded.read(ALICE, "guarded")).toEqual({});
});
