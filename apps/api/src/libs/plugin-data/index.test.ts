import { afterAll, beforeEach, expect, test } from "bun:test";
import { Secret } from "@unset-sh/server-kit";
import { parseDid, type Did } from "../../shared/identity/index.ts";
import type { PluginData } from "../../modules/plugins/broker.ts";
import { guardedFetch } from "../egress/library-fetch.ts";
import { fakeResolver, loopbackDial } from "../egress/remote.fake.ts";
import { createNetGuardWith } from "../egress/request.ts";
import { createPluginData, pluginDataPolicy } from "./index.ts";

const stored = new Map<string, string>();
const seen: string[] = [];
let down = false;
const etagOf = (text: string) => `"${new Bun.CryptoHasher("md5").update(text).digest("hex")}"`;
/** Whether the object is as the request's condition says, as the store decides it. */
const meets = (request: Request, held: string | undefined) => {
  const [match, none] = [request.headers.get("if-match"), request.headers.get("if-none-match")];
  if (match !== null) return held !== undefined && etagOf(held) === match;
  return none === null || held === undefined;
};
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: async (request) => {
    const url = new URL(request.url);
    seen.push(`${request.method} ${url.pathname} ${url.searchParams.has("X-Amz-Signature")}`);
    if (down) return new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 });
    const held = stored.get(url.pathname);
    if (request.method === "PUT") {
      const text = await request.text();
      if (!meets(request, held)) return new Response("<Error><Code>PreconditionFailed</Code></Error>", { status: 412 });
      stored.set(url.pathname, text);
      return new Response(null, { headers: { etag: etagOf(text) } });
    }
    if (request.method === "DELETE") {
      if (!meets(request, held)) return new Response("<Error><Code>PreconditionFailed</Code></Error>", { status: 412 });
      stored.delete(url.pathname);
      return new Response(null, { status: 204 });
    }
    return held === undefined
      ? new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 })
      : new Response(held, { headers: { etag: etagOf(held) } });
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

/** The version of what is stored now. */
const versionNow = async (from: PluginData, plugin: string) => (await from.read(ALICE, plugin)).version ?? "none";

const NOTHING = { values: {}, version: null };

test("a member's values live in one signed object under the plugin's prefix, until they are removed", async () => {
  expect(await data.read(ALICE, "notes")).toEqual(NOTHING);
  await data.write(ALICE, "notes", { cursor: { at: 3 } }, await data.create(ALICE, "notes"));
  expect((await data.read(ALICE, "notes")).values).toEqual({ cursor: { at: 3 } });
  await data.write(ALICE, "notes", { cursor: { at: 4 } }, await versionNow(data, "notes"));
  expect((await data.read(ALICE, "notes")).values).toEqual({ cursor: { at: 4 } });
  expect(await data.read(ALICE, "other")).toEqual(NOTHING);
  expect(await data.remove(ALICE, "notes", await versionNow(data, "notes"))).toBe(true);
  expect(await data.read(ALICE, "notes")).toEqual(NOTHING);
  expect(new Set(seen.filter((line) => line.includes(OBJECT)))).toEqual(
    new Set([`GET ${OBJECT} true`, `PUT ${OBJECT} true`, `DELETE ${OBJECT} true`]),
  );
});

test("a write is refused once the copy it read was replaced or removed, the same values stored again included", async () => {
  await data.write(ALICE, "notes", { a: {} }, await data.create(ALICE, "notes"));
  const version = await versionNow(data, "notes");
  await data.write(ALICE, "notes", { a: {} }, version);
  await expect(data.write(ALICE, "notes", { late: {} }, version)).rejects.toThrow();
  await data.remove(ALICE, "notes", await versionNow(data, "notes"));
  await expect(data.write(ALICE, "notes", { late: {} }, version)).rejects.toThrow();
  expect(await data.read(ALICE, "notes")).toEqual(NOTHING);
  await data.write(ALICE, "notes", { a: {} }, await data.create(ALICE, "notes"));
  await expect(data.write(ALICE, "notes", { late: {} }, version)).rejects.toThrow();
  await expect(data.create(ALICE, "notes")).rejects.toThrow();
  expect((await data.read(ALICE, "notes")).values).toEqual({ a: {} });
});

test("a refusal, or an object that is not values, throws", async () => {
  stored.set(OBJECT, "[1]");
  await expect(data.read(ALICE, "notes")).rejects.toThrow();
  down = true;
  await expect(data.read(ALICE, "notes")).rejects.toThrow();
  await expect(data.create(ALICE, "notes")).rejects.toThrow();
  await expect(data.write(ALICE, "notes", { a: {} }, '"x"')).rejects.toThrow();
  await expect(data.version(ALICE, "notes")).rejects.toThrow();
  await expect(data.remove(ALICE, "notes", '"x"')).rejects.toThrow();
});

test("a delete takes the copy it names and no other, and one that is not values can go too", async () => {
  expect(await data.version(ALICE, "notes")).toBeNull();
  const version = await data.create(ALICE, "notes");
  expect(await data.version(ALICE, "notes")).toBe(version);
  await data.write(ALICE, "notes", { newer: {} }, version);
  expect(await data.remove(ALICE, "notes", version)).toBe(false);
  expect((await data.read(ALICE, "notes")).values).toEqual({ newer: {} });
  stored.set(OBJECT, "[1]");
  expect(await data.remove(ALICE, "notes", (await data.version(ALICE, "notes")) ?? "none")).toBe(true);
  expect(await data.version(ALICE, "notes")).toBeNull();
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
  await guarded.write(ALICE, "guarded", { a: {} }, await guarded.create(ALICE, "guarded"));
  expect((await guarded.read(ALICE, "guarded")).values).toEqual({ a: {} });
  const version = await versionNow(guarded, "guarded");
  await guarded.write(ALICE, "guarded", { b: {} }, version);
  await expect(guarded.write(ALICE, "guarded", { late: {} }, version)).rejects.toThrow();
  expect((await guarded.read(ALICE, "guarded")).values).toEqual({ b: {} });
  expect(await guarded.remove(ALICE, "guarded", version)).toBe(false);
  expect(await guarded.remove(ALICE, "guarded", await versionNow(guarded, "guarded"))).toBe(true);
  expect(await guarded.read(ALICE, "guarded")).toEqual(NOTHING);
});
