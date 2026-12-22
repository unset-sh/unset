// How much of a server's answers one read takes. The servers here are hostile or very full; the calls, the session and
// the readers are the real ones over a fake network.
import { describe, expect, test } from "bun:test";
import { P256Keypair } from "@atproto/crypto";
import { spacesOf } from "../../domains/account/export.ts";
import { createGraph, type GraphPorts } from "../../domains/graph/graph.ts";
import type { Did } from "../../domains/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import { boundAtprotoFetch } from "./bounded-fetch.ts";
import { createCardRepo } from "./pds/card-repo.ts";
import { createPdsCall } from "./pds/pds-call.ts";
import {
  createForeignSpaceWrites,
  createMemberRecordsCleanup,
  createMemberLists,
  createPrivateRecords,
  createPublicRecords,
  createSpaceCardRepo,
  createSpaceFinder,
} from "./pds/space-repo.ts";
import { createSpaceReader } from "./space-reader.ts";

const ME = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const STRANGER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const FRIEND = "did:plc:cccccccccccccccccccccccc" as Did;
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
const silent: Logger = { info() {}, warn() {}, error() {}, logError() {} };

/** One page of a listing for the query it was asked with. */
type Pages = (query: URLSearchParams) => Response | Promise<Response>;
const LISTINGS = ["repo.listRecords", "space.listRecords", "memberspace.listMembers"];

/** The member's own PDS, whose listings `pages` answers, and how many pages were asked for. */
function memberPds(pages: Pages, { callTimeoutMs, most = 300 }: { callTimeoutMs?: number; most?: number } = {}) {
  const asked = { pages: 0 };
  const answer = async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = url.pathname.slice("/xrpc/com.atproto.".length);
    if (method === "space.listSpaces") {
      return Response.json({ spaces: [{ space: `at:space/${ME}/${url.searchParams.get("spaceType")}/self` }] });
    }
    if (method === "space.getDelegationToken") return Response.json({ token: "delegation" });
    if (LISTINGS.includes(method)) {
      asked.pages += 1;
      // A read without a bound must fail the test, not hang it.
      if (asked.pages > most) return Response.json({}, { status: 501 });
      return pages(url.searchParams);
    }
    if (method === "space.getRecord") return Response.json({ error: "RecordNotFound" }, { status: 400 });
    return Response.json({ uri: `at://${ME}/sh.unset.graph.declaration/self`, cid: CID });
  };
  // The OAuth client's own fetch is bounded the same way (oauth/oauth-client.ts).
  const bounded = boundAtprotoFetch(answer);
  const fetchHandler = (path: string, init?: RequestInit) => bounded(new URL(path, "https://pds.test"), init);
  const { pdsCall } = createPdsCall({
    client: { restore: async () => ({ fetchHandler }) },
    endSessions: async () => undefined,
    tokenSetRemains: async () => true,
    log: silent,
    ...(callTimeoutMs === undefined ? {} : { callTimeoutMs }),
  });
  return { asked, pdsCall };
}

/** A reader whose network holds `writers` in the member's inbox and answers their listings with `pages`. */
async function network(
  pdsCall: ReturnType<typeof memberPds>["pdsCall"],
  pages: (repo: Did) => Pages,
  writers: Pages = () => Response.json({ repos: [{ repo: STRANGER }, { repo: FRIEND }] }),
) {
  const key = (await P256Keypair.create()).did().slice("did:key:".length);
  const asked: string[] = [];
  const reader = createSpaceReader({
    pdsCall,
    fetch: async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.host === "plc.test") {
        const did = decodeURIComponent(url.pathname.slice(1));
        return Response.json({
          "@context": ["https://www.w3.org/ns/did/v1"],
          id: did,
          verificationMethod: [
            { id: `${did}#atproto_kem`, type: "Multikey", controller: did, publicKeyMultibase: key },
          ],
          service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: "https://pds.test" }],
        });
      }
      const method = url.pathname.slice("/xrpc/com.atproto.space.".length);
      const repo = url.searchParams.get("repo") as Did;
      if (method === "authorizeSpaceSync") return Response.json({ credential: "credential" });
      if (method === "listWriters") return writers(url.searchParams);
      if (method === "getRecord") {
        return repo === FRIEND && url.searchParams.get("collection") === "sh.unset.graph.friendRequest"
          ? Response.json({ cid: CID, value: { subject: ME, createdAt: "2026-12-05T12:00:00.000Z", requestId: "r1" } })
          : Response.json({ error: "RecordNotFound" }, { status: 400 });
      }
      asked.push(repo);
      if (asked.length > 300) return Response.json({}, { status: 501 });
      return pages(repo)(url.searchParams);
    },
    plcUrl: new URL("https://plc.test"),
  });
  return { asked, reader };
}

const next = (query: URLSearchParams) => Number(query.get("cursor") ?? 0) + 1;
const entry = (rkey: string, value: unknown = {}) => ({
  uri: `at://${ME}/sh.unset.card/${rkey}`,
  did: `did:plc:${rkey.padEnd(24, "a")}`,
  read: true,
  rkey,
  cid: CID,
  value,
});

const listOf = (query: URLSearchParams) => (query.has("collection") ? "records" : "members");

/** Pages of nearly 1 MiB, the most one answer may hold, that never end. */
const heavy: Pages = (query) =>
  Response.json({
    [listOf(query)]: [entry(`k${next(query)}`, { pad: "x".repeat(1_000_000) })],
    cursor: String(next(query)),
  });
/** The same size of text, all of it empty arrays, which fill many times their length in memory. */
const hollow: Pages = (query) =>
  new Response(`{"${listOf(query)}":[{"rkey":"a","value":[${"[],".repeat(330_000)}[]]}],"cursor":"${next(query)}"}`);
/** `count` small records, 100 to a page, as an ordinary PDS lists them. */
const full =
  (count: number): Pages =>
  (query) => {
    const from = Number(query.get("cursor") ?? 0);
    const size = Math.min(100, count - from);
    const records = Array.from({ length: size }, (_, at) => entry(String(from + at)));
    return Response.json({ [listOf(query)]: records, ...(size === 0 ? {} : { cursor: String(from + size) }) });
  };

/** `sizes.length` records of that many bytes each, as many to a page as asked. */
const large =
  (...sizes: number[]): Pages =>
  (query) => {
    const from = Number(query.get("cursor") ?? 0);
    const page = sizes.slice(from, from + Number(query.get("limit")));
    const records = page.map((size, at) => entry(String(from + at), { pad: "x".repeat(size) }));
    return Response.json({
      [listOf(query)]: records,
      ...(page.length === 0 ? {} : { cursor: String(from + page.length) }),
    });
  };
/** More than one answer may hold (bounded-fetch.ts). */
const TOO_LARGE = 1024 * 1024 + 1;

/** Pages of one entry without a key or CID that never end, `ms` apart. */
const slowly =
  (ms: number): Pages =>
  async (query) => {
    await Bun.sleep(ms);
    return Response.json({ [listOf(query)]: [{ value: {} }], cursor: String(next(query)) });
  };

/** No page is asked for any more: the one under way may still be counted, and then nothing is. */
async function expectQuiet(asked: { readonly pages: number }) {
  await Bun.sleep(20);
  const { pages } = asked;
  await Bun.sleep(100);
  expect(asked.pages).toBe(pages);
}

type PdsCall = ReturnType<typeof memberPds>["pdsCall"];
const listings: [string, (pdsCall: PdsCall) => Promise<{ ok: boolean; failure?: unknown; size?: number }>][] = [
  ["the private records", async (call) => sized(await createPrivateRecords(call).list(ME, "sh.unset.bookmark"))],
  ["the private cards", async (call) => sized(await createSpaceCardRepo(call).listRecords(ME, "sh.unset.card"))],
  ["the public cards", async (call) => sized(await createCardRepo(call).listRecords(ME, "sh.unset.card"))],
  ["the public copies", async (call) => sized(await createPublicRecords(call).list(ME, "sh.unset.graph.follow"))],
  ["a member list", async (call) => sized(await createMemberLists(call).list(ME, "sh.unset.space.friends"))],
];
function sized(
  result: { ok: true; value?: readonly unknown[]; records?: readonly unknown[] } | { ok: false; failure: unknown },
) {
  return result.ok ? { ok: true, size: (result.value ?? result.records ?? []).length } : result;
}

describe.each(listings)("%s", (_name, list) => {
  test("that never end are unavailable after 16 MB", async () => {
    const { asked, pdsCall } = memberPds(heavy);
    expect(await list(pdsCall)).toEqual({ ok: false, failure: "pds_unreachable" });
    expect(asked.pages).toBeLessThanOrEqual(17);
  });

  test("made of empty values are unavailable at the first page", async () => {
    const { asked, pdsCall } = memberPds(hollow);
    expect(await list(pdsCall)).toEqual({ ok: false, failure: "pds_unreachable" });
    expect(asked.pages).toBe(1);
  });

  test("too large for one answer together are listed whole in smaller pages", async () => {
    const { pdsCall } = memberPds(large(...Array<number>(25).fill(60_000), 900_000, 900_000));
    expect(await list(pdsCall)).toEqual({ ok: true, size: 27 });
  });

  test("with one too large for any answer are unavailable, never listed without it", async () => {
    const { pdsCall } = memberPds(large(10, TOO_LARGE, 10));
    expect(await list(pdsCall)).toEqual({ ok: false, failure: "pds_unreachable" });
  });

  test("that repeat a cursor are unavailable", async () => {
    const { asked, pdsCall } = memberPds((query) =>
      Response.json({ [listOf(query)]: [entry("a")], cursor: next(query) % 2 === 0 ? "2" : "1" }),
    );
    expect(await list(pdsCall)).toEqual({ ok: false, failure: "pds_unreachable" });
    expect(asked.pages).toBeLessThanOrEqual(3);
  });

  test("stop being asked for once the call's time is over", async () => {
    // Entries nobody can use, a new cursor each time, and a server that takes its time.
    const { asked, pdsCall } = memberPds(slowly(5), { callTimeoutMs: 40 });
    expect(await list(pdsCall)).toEqual({ ok: false, failure: "pds_unreachable" });
    await expectQuiet(asked);
  });

  test("are listed whole up to 10,000, and past that are unavailable, never cut short", async () => {
    expect(await list(memberPds(full(1_234)).pdsCall)).toEqual({ ok: true, size: 1_234 });
    expect(await list(memberPds(full(10_000)).pdsCall)).toEqual({ ok: true, size: 10_000 });
    expect(await list(memberPds(full(10_001)).pdsCall)).toEqual({ ok: false, failure: "pds_unreachable" });
  });
});

describe("records others wrote in a space", () => {
  const space = `at:space/${ME}/sh.unset.space.inbox/self`;

  test("that never end are unavailable after 16 MB", async () => {
    const { asked, reader } = await network(memberPds(heavy).pdsCall, () => heavy);
    expect(await reader.list(ME, space, STRANGER, "sh.unset.graph.notice")).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(asked.length).toBeLessThanOrEqual(17);
  });

  test("too large for one answer together are listed whole; with one too large for any, they are unavailable", async () => {
    const { pdsCall } = memberPds(full(0));
    const { reader } = await network(pdsCall, (repo) => large(600_000, repo === STRANGER ? TOO_LARGE : 600_000));
    const listed = await reader.list(ME, space, FRIEND, "sh.unset.graph.notice");
    expect(listed.ok && listed.records.map(({ rkey }) => rkey)).toEqual(["0", "1"]);
    expect(await reader.list(ME, space, STRANGER, "sh.unset.graph.notice")).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });

  test("that cannot be listed whole leave their space out of an export, which says so", async () => {
    const { pdsCall } = memberPds(full(0));
    const { reader } = await network(
      pdsCall,
      () => (query) => (query.get("collection") === "sh.unset.bookmark" ? large(TOO_LARGE) : large(10))(query),
    );
    const held = await spacesOf(createSpaceFinder(pdsCall), reader.list, ME);
    expect(held.map((each) => each.available)).toEqual([false, true, true, true]);
  });

  test("cost a member's inbox one page of a stranger who left too much, and nothing of anyone else", async () => {
    const { pdsCall } = memberPds(full(0));
    const { asked, reader } = await network(pdsCall, (repo) => (repo === STRANGER ? heavy : full(0)));
    const graph = createGraph({
      own: createPrivateRecords(pdsCall),
      foreign: createForeignSpaceWrites(pdsCall),
      members: createMemberLists(pdsCall),
      reader,
      isMember: async () => true,
      tell: async () => undefined,
      now: () => "2026-12-06T12:00:00.000Z",
      newKey: () => "3jzfcijpj2z2a",
    } satisfies GraphPorts);
    expect(await graph.inbox(ME)).toEqual({
      ok: true,
      value: { requests: [{ did: FRIEND, kind: "friend", createdAt: "2026-12-05T12:00:00.000Z" }], notices: [] },
    });
    expect(asked.filter((repo) => repo === STRANGER)).toHaveLength(1);
  });

  test("have writers named a page at a time, without those removed, and never a page longer than asked", async () => {
    const removed = { $type: "com.atproto.space.defs#repoRemoved", repo: STRANGER };
    const { pdsCall } = memberPds(full(0));
    const { reader } = await network(
      pdsCall,
      () => full(0),
      (query) => {
        if (query.get("cursor") === "long") return Response.json({ repos: [], cursor: "x".repeat(513) });
        if (query.get("cursor") === "same") return Response.json({ repos: [], cursor: "same" });
        const page = [removed, { repo: FRIEND }].slice(
          0,
          query.get("cursor") === "full" ? 2 : Number(query.get("limit")),
        );
        return Response.json({ repos: page, cursor: "next" });
      },
    );
    expect(await reader.writers(ME, space, 2)).toEqual({ ok: true, repos: [FRIEND], cursor: "next" });
    expect(await reader.writers(ME, space, 1)).toEqual({ ok: true, repos: [], cursor: "next" });
    expect(await reader.writers(ME, space, 1, "same")).toEqual({ ok: true, repos: [] });
    expect(await reader.writers(ME, space, 1, "full")).toEqual({ ok: false, reason: "unavailable" });
    expect(await reader.writers(ME, space, 1, "long")).toEqual({ ok: false, reason: "unavailable" });
  });

  test("take from one bound for a whole export", async () => {
    const { pdsCall } = memberPds(full(0));
    const small = await network(pdsCall, () => full(300));
    const held = await spacesOf(createSpaceFinder(pdsCall), small.reader.list, ME);
    expect(held.every((each) => each.available)).toBe(true);
    const large = await network(pdsCall, () => heavy);
    const refused = await spacesOf(createSpaceFinder(pdsCall), large.reader.list, ME);
    expect(refused.some((each) => each.available)).toBe(false);
    expect(large.asked.length).toBeLessThanOrEqual(54);
  });
});

describe("erasing what a member wrote", () => {
  const PEOPLE = Array.from(
    { length: 250 },
    (_, at) => `did:plc:${at.toString(5).replaceAll("0", "a").replaceAll("1", "b").padStart(24, "f")}`,
  );

  /** A PDS that keeps what it is given: follows of everyone, and a notice in each inbox. It fails past `calls` calls. */
  function store() {
    const own = `at:space/${ME}/sh.unset.space.private/self`;
    const kept = new Map<string, string[]>([[`${own} sh.unset.graph.follow`, [...PEOPLE]]]);
    for (const did of PEOPLE) kept.set(`at:space/${did}/sh.unset.space.inbox/self sh.unset.graph.notice`, ["n1"]);
    const world = { calls: Number.POSITIVE_INFINITY, asked: 0 };
    const drop = (at: string, rkeys: readonly string[]) =>
      kept.set(
        at,
        (kept.get(at) ?? []).filter((rkey) => !rkeys.includes(rkey)),
      );
    const fetchHandler = async (path: string, init: RequestInit) => {
      const url = new URL(path, "https://pds.test");
      const query = url.searchParams;
      world.asked += 1;
      if (world.asked > world.calls) return Response.json({ error: "InternalServerError" }, { status: 500 });
      switch (url.pathname.slice("/xrpc/com.atproto.".length)) {
        case "space.listSpaces":
          return Response.json({
            spaces: query.get("spaceType") === "sh.unset.space.private" ? [{ space: own }] : [],
          });
        case "space.listRecords": {
          // As the reference PDS pages: the last key is the cursor, and the page after it starts behind that key.
          const all = (kept.get(`${query.get("space")} ${query.get("collection")}`) ?? []).toSorted();
          const page = all.filter((rkey) => rkey > (query.get("cursor") ?? "")).slice(0, 100);
          return Response.json({ records: page.map((rkey) => ({ rkey })), cursor: page.at(-1) });
        }
        case "space.deleteRecord": {
          const body = JSON.parse(init.body as string) as Record<string, string>;
          drop(`${body.space} ${body.collection}`, [String(body.rkey)]);
          return Response.json({});
        }
        case "space.applyWrites": {
          const { space, writes } = JSON.parse(init.body as string) as {
            space: string;
            writes: { collection: string; rkey: string }[];
          };
          for (const { collection, rkey } of writes) drop(`${space} ${collection}`, [rkey]);
          return Response.json({ results: [] });
        }
        default:
          return Response.json({
            handle: "me.test",
            did: ME,
            didDoc: {},
            collections: [],
            handleIsCorrect: true,
          });
      }
    };
    const { pdsCall } = createPdsCall({
      client: { restore: async () => ({ fetchHandler }) },
      endSessions: async () => undefined,
      tokenSetRemains: async () => true,
      log: silent,
    });
    return { world, pdsCall, left: () => [...kept.values()].flat().length };
  }

  test("goes on where it stopped, and is done only when nothing is left", async () => {
    const { world, pdsCall, left } = store();
    const erase = createMemberRecordsCleanup(pdsCall);
    expect(left()).toBe(500);
    // Each try gets 600 calls; clearing 250 inboxes takes about 1,000.
    const tries: string[] = [];
    while (tries.at(-1) !== "ok" && tries.length < 5) {
      world.calls = world.asked + 600;
      const before = left();
      tries.push(await erase(ME));
      expect(left()).toBeLessThan(before);
    }
    expect(tries).toEqual(["failed", "failed", "ok"]);
    expect(left()).toBe(0);
  });

  test("fails when a listing never ends or repeats a cursor", async () => {
    const page = (query: URLSearchParams, cursor: string) =>
      Response.json({ [listOf(query)]: [entry(`k${next(query)}`)], cursor });
    const endless = memberPds((query) => page(query, String(next(query))), { most: 5_000 });
    expect(await createMemberRecordsCleanup(endless.pdsCall)(ME)).toBe("failed");
    expect(endless.asked.pages).toBeLessThan(3_000);

    const repeating = memberPds((query) => page(query, "again"), { most: 5_000 });
    expect(await createMemberRecordsCleanup(repeating.pdsCall)(ME)).toBe("failed");
    expect(repeating.asked.pages).toBeLessThan(5);
  });

  test("stops asking once its time is over", async () => {
    const { asked, pdsCall } = memberPds(async (query) => {
      await Bun.sleep(5);
      return Response.json({ [listOf(query)]: [entry(`k${next(query)}`)], cursor: String(next(query)) });
    });
    expect(await createMemberRecordsCleanup(pdsCall, 40)(ME)).toBe("failed");
    expect(asked.pages).toBeGreaterThan(1);
    await expectQuiet(asked);
  });
});
