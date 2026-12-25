// How much of a server's answers one read takes. The servers here are hostile or very full; the calls, the session and
// the readers are the real ones over a fake network.
import { spaceAnswer } from "./test-space-rules.ts";
import { describe, expect, test } from "bun:test";
import { SPACE_COLLECTIONS, spacesOf } from "../../modules/account/export.ts";
import { endedInMemory } from "../../modules/graph/test-world.ts";
import { createGraph, type GraphPorts } from "../../modules/graph/graph.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import { boundAtprotoFetch } from "./bounded-fetch.ts";
import { createCardRepo } from "./pds/card-repo.ts";
import { createPdsCall } from "./pds/pds-call.ts";
import { memberClient } from "./pds/repo-client.ts";
import type { PdsOperation } from "./pds/repo-record.ts";
import {
  createForeignSpaceWrites,
  createMemberRecordsCleanup,
  createMemberLists,
  createPrivateRecords,
  createPublicRecords,
  createSpaceCardRepo,
  createSpaceFinder,
} from "./pds/space-repo.ts";
import { online } from "./identity.fake.ts";
import { spaceHost } from "./space-host.fake.ts";
import { onePerCall } from "./space-reader.ts";

const ME = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const STRANGER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const FRIEND = "did:plc:cccccccccccccccccccccccc" as Did;
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
const silent: Logger = { info() {}, warn() {}, error() {}, logError() {} };

/** One page of a listing for the query it was asked with. */
type Pages = (query: URLSearchParams) => Response | Promise<Response>;
const LISTINGS = ["repo.listRecords", "space.listRecords", "memberspace.listMembers"];

/** One space of the type asked for, as an ordinary PDS lists it. */
const oneSpace: Pages = (query) =>
  Response.json({ spaces: [{ space: `at:space/${ME}/${query.get("spaceType")}/self` }] });

/** The member's own PDS, whose listings `pages` answers and whose spaces `spaces`, and how many pages were asked for. */
function memberPds(
  pages: Pages,
  { callTimeoutMs, most = 300, spaces = oneSpace }: { callTimeoutMs?: number; most?: number; spaces?: Pages } = {},
) {
  const asked = { pages: 0 };
  let tokens = 0;
  const answer = async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = url.pathname.slice("/xrpc/com.atproto.".length);
    if (method === "space.listSpaces") return spaces(url.searchParams);
    if (method === "space.getSpace") return spaceAnswer(url.searchParams.get("space"));
    if (method === "space.getDelegationToken") return Response.json({ token: `delegation-${(tokens += 1)}` });
    if (LISTINGS.includes(method)) {
      asked.pages += 1;
      // A read without a bound must fail the test, not hang it.
      if (asked.pages > most) return Response.json({}, { status: 501 });
      return pages(url.searchParams);
    }
    if (method === "space.getRecord") return Response.json({ error: "RecordNotFound" }, { status: 400 });
    return Response.json({ uri: `at://${ME}/sh.unset.declaration/self`, cid: CID });
  };
  // The OAuth client's own fetch is bounded the same way (oauth/oauth-client.ts).
  const bounded = boundAtprotoFetch(answer);
  const fetchHandler = (path: string, init?: RequestInit) => bounded(new URL(path, "https://pds.test"), init);
  const { pdsCall } = createPdsCall({
    client: { restore: async () => ({ fetchHandler }) },
    attempt: (use) => use(),
    forgetGrant: async () => undefined,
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
  const host = await spaceHost();
  const asked: string[] = [];
  const authorized: string[] = [];
  const reader = onePerCall(
    online({
      pdsCall,
      fetch: async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.host === "plc.test") {
          const did = decodeURIComponent(url.pathname.slice(1));
          return Response.json({
            "@context": ["https://www.w3.org/ns/did/v1"],
            id: did,
            verificationMethod: [host.verificationMethod(did)],
            service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: "https://pds.test" }],
          });
        }
        const method = url.pathname.slice("/xrpc/com.atproto.space.".length);
        const repo = url.searchParams.get("repo") as Did;
        if (method === "authorizeSpaceSync") {
          authorized.push(url.host);
          return host.credential({ input, init });
        }
        if (method === "listWriters") return writers(url.searchParams);
        if (method === "getRecord") {
          return repo === FRIEND && url.searchParams.get("collection") === "sh.unset.graph.friendRequest"
            ? host.record({ input, init }, { subject: ME, createdAt: "2026-12-05T12:00:00.000Z", requestId: "r1" })
            : Response.json({ error: "RecordNotFound" }, { status: 400 });
        }
        asked.push(repo);
        if (asked.length > 300) return Response.json({}, { status: 501 });
        return pages(repo)(url.searchParams);
      },
    }),
  );
  return { asked, authorized, reader };
}

const next = (query: URLSearchParams) => Number(query.get("cursor") ?? 0) + 1;
const entry = (rkey: string, value: unknown = {}) => ({
  uri: `at://${ME}/sh.unset.card/${rkey}`,
  did: `did:plc:${rkey.padEnd(24, "a")}`,
  read: true,
  write: false,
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
  new Response(
    `{"${listOf(query)}":[{"uri":"at://${ME}/sh.unset.card/a","did":"${STRANGER}","read":true,"write":false,` +
      `"rkey":"a","cid":"${CID}","value":[${"[],".repeat(330_000)}[]]}],"cursor":"${next(query)}"}`,
  );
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

/** Pages of one entry that never end, `ms` apart. */
const slowly =
  (ms: number): Pages =>
  async (query) => {
    await Bun.sleep(ms);
    return Response.json({ [listOf(query)]: [entry("a")], cursor: String(next(query)) });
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
  [
    "the private records",
    async (call) => sized(await createPrivateRecords(call).list(ME, "community.lexicon.bookmarks.bookmark")),
  ],
  ["the private cards", async (call) => sized(await createSpaceCardRepo(call).listRecords(ME, "sh.unset.card"))],
  ["the public cards", async (call) => sized(await createCardRepo(call).listRecords(ME, "sh.unset.card"))],
  ["the public copies", async (call) => sized(await createPublicRecords(call).list(ME, "sh.unset.card"))],
  ["a member list", async (call) => sized(await createMemberLists(call, silent).list(ME, "sh.unset.space.friends"))],
];
function sized(
  result: { ok: true; value?: readonly unknown[]; records?: readonly unknown[] } | { ok: false; failure: unknown },
) {
  return result.ok ? { ok: true, size: (result.value ?? result.records ?? []).length } : result;
}

/** Pages that do not say all they should. Each holds one good entry, so a listing of size 1 is a part taken for the whole. */
const incomplete: [string, (query: URLSearchParams) => object][] = [
  ["an entry that is nothing", () => ({ entries: [entry("a"), null] })],
  ["an entry that is a list", () => ({ entries: [entry("a"), []] })],
  ["an entry that names nothing", () => ({ entries: [entry("a"), { value: {} }] })],
  [
    "an entry under no usable name",
    () => ({
      entries: [entry("a"), { ...entry("b"), rkey: "b/c", did: "nobody", uri: `at://${ME}/sh.unset.card/b/c` }],
    }),
  ],
  [
    "an entry without its version, or without what a member may do",
    () => ({ entries: [entry("a"), { ...entry("b"), cid: "bafyreicid", read: "yes" }] }),
  ],
  ["a cursor that is a number", () => ({ entries: [entry("a")], cursor: 2 })],
  ["a cursor that is null", () => ({ entries: [entry("a")], cursor: null })],
];
const pageOf =
  (made: (query: URLSearchParams) => object): Pages =>
  (query) => {
    const { entries, ...rest } = made(query) as { entries: unknown };
    return Response.json({ [listOf(query)]: entries, ...rest });
  };

test.each([
  ["the private cards", createSpaceCardRepo],
  ["the public cards", createCardRepo],
])("%s that end with an empty cursor are listed, but not for a caller that needs a clear end", async (_name, repo) => {
  const cards = repo(memberPds(pageOf(() => ({ entries: [entry("a")], cursor: "" }))).pdsCall);
  expect(sized(await cards.listRecords(ME, "sh.unset.card"))).toEqual({ ok: true, size: 1 });
  expect(await cards.listRecords(ME, "sh.unset.card", undefined, true)).toMatchObject({ ok: false });
  const whole = repo(memberPds(pageOf(() => ({ entries: [entry("a")] }))).pdsCall);
  expect(sized(await whole.listRecords(ME, "sh.unset.card", undefined, true))).toEqual({ ok: true, size: 1 });
});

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

  test.each(incomplete)("with %s are unavailable, never listed without it", async (_what, made) => {
    expect(await list(memberPds(pageOf(made)).pdsCall)).toEqual({ ok: false, failure: "pds_unreachable" });
  });

  test("whose content is odd are listed all the same", async () => {
    const odd = [null, 7, "text", [], { $type: 1 }, JSON.parse('{"__proto__": {}}') as unknown];
    const { pdsCall } = memberPds(pageOf(() => ({ entries: odd.map((value, at) => entry(`k${at}`, value)) })));
    expect(await list(pdsCall)).toEqual({ ok: true, size: odd.length });
  });

  test("that repeat a cursor are unavailable", async () => {
    const { asked, pdsCall } = memberPds((query) =>
      Response.json({ [listOf(query)]: [entry("a")], cursor: next(query) % 2 === 0 ? "2" : "1" }),
    );
    expect(await list(pdsCall)).toEqual({ ok: false, failure: "pds_unreachable" });
    expect(asked.pages).toBeLessThanOrEqual(3);
  });

  test("stop being asked for once the call's time is over", async () => {
    // A new cursor each time, and a server that takes its time.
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

  test.each(incomplete)("with %s are unavailable", async (_what, made) => {
    const { reader } = await network(memberPds(full(0)).pdsCall, () => pageOf(made));
    expect(await reader.list(ME, space, STRANGER, "sh.unset.graph.notice")).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });

  test.each([
    ["an entry that is nothing", { repos: [{ repo: FRIEND }, null] }],
    ["an entry that names nobody", { repos: [{ repo: FRIEND }, {}] }],
    ["an entry under no usable name", { repos: [{ repo: FRIEND }, { repo: "nobody" }] }],
    ["a removal of nobody", { repos: [{ repo: FRIEND }, { $type: "com.atproto.space.defs#repoRemoved" }] }],
    ["a cursor that is a number", { repos: [{ repo: FRIEND }], cursor: 5 }],
    ["a cursor that is null", { repos: [{ repo: FRIEND }], cursor: null }],
  ])("have writers that are unavailable with %s", async (_what, answer) => {
    const { reader } = await network(
      memberPds(full(0)).pdsCall,
      () => full(0),
      () => Response.json(answer),
    );
    expect(await reader.writers(ME, space, 100)).toEqual({ ok: false, reason: "unavailable" });
  });

  test("have a writer unset cannot resolve named with the rest, who must not cost the owner the page", async () => {
    const odd = "did:web:localhost%3A3000";
    const answer = () => Response.json({ repos: [{ repo: odd }, { repo: FRIEND }] });
    const { reader } = await network(memberPds(full(0)).pdsCall, () => full(0), answer);
    expect(await reader.writers(ME, space, 100)).toEqual({ ok: true, repos: [odd as Did, FRIEND] });
  });

  test("that cannot be listed whole are missing from an export, which says so beside the rest of their space", async () => {
    const { pdsCall } = memberPds(full(0));
    const { reader } = await network(
      pdsCall,
      () => (query) =>
        (query.get("collection") === "community.lexicon.bookmarks.bookmark" ? large(TOO_LARGE) : large(10))(query),
    );
    const held = await spacesOf(createSpaceFinder(pdsCall), reader.list, ME);
    expect(held.map((each) => each.available)).toEqual([true, false, true, true, true]);
  });

  test("cost a member's inbox one page of a stranger who left too much, and nothing of anyone else", async () => {
    const { pdsCall } = memberPds(full(0));
    const { asked, authorized, reader } = await network(pdsCall, (repo) => (repo === STRANGER ? heavy : full(0)));
    const graph = createGraph({
      own: createPrivateRecords(pdsCall),
      foreign: createForeignSpaceWrites(pdsCall),
      members: createMemberLists(pdsCall, silent),
      reader,
      ended: endedInMemory(),
      hasProfile: async () => "yes",
      knownHere: async () => true,
      active: async () => true,
      tell: async () => undefined,
      now: () => "2026-12-06T12:00:00.000Z",
      newKey: () => "3jzfcijpj2z2a",
    } satisfies GraphPorts);
    expect(await graph.inbox(ME)).toEqual({
      ok: true,
      value: {
        requests: [{ did: FRIEND, kind: "friend", createdAt: "2026-12-05T12:00:00.000Z", request: "id:r1" }],
        notices: [],
        // The stranger may have asked too.
        incomplete: true,
      },
    });
    expect(asked.filter((repo) => repo === STRANGER)).toHaveLength(1);
    // One run asks the inbox's host for access once, however many people wrote there.
    expect(authorized).toHaveLength(1);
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
        if (query.get("cursor") === "stuck") return Response.json({ repos: [{ repo: FRIEND }], cursor: "stuck" });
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
    expect(await reader.writers(ME, space, 1, "stuck")).toEqual({ ok: false, reason: "unavailable" });
    expect(await reader.writers(ME, space, 1, "full")).toEqual({ ok: false, reason: "unavailable" });
    expect(await reader.writers(ME, space, 1, "long")).toEqual({ ok: false, reason: "unavailable" });
  });

  /** What a list that never says it ended answers with after `first`, its first page. */
  const unclear: [string, (first: object, second: object, empty: object) => readonly object[], number][] = [
    ["ends in an empty cursor", (first, second) => [first, { ...second, cursor: "" }], 2],
    ["repeats its cursor on an empty page", (first, _second, empty) => [first, { ...empty, cursor: "1" }], 1],
    ["repeats its page and cursor", (first) => [first, first], 1],
  ];

  test.each(unclear)(
    "whose list %s are in an export once each, which says some may be missing",
    async (_how, answers, count) => {
      const { pdsCall } = memberPds(full(0));
      const page = (rkey: string) => ({ records: [entry(rkey)], cursor: "1" });
      const { reader } = await network(pdsCall, () => (query) => {
        if (query.get("collection") !== "sh.unset.card")
          return full(query.get("collection") === "sh.unset.fence" ? 1 : 0)(query);
        const [first, second] = answers(page("a"), page("b"), { records: [] });
        return Response.json(query.has("cursor") ? second : first);
      });
      const held = await spacesOf(createSpaceFinder(pdsCall), reader.list, ME);
      // The collections after it are read too: the last one holds the record "0".
      const keys = [...["a", "b"].slice(0, count), "0"];
      expect(held.map((each) => (each.available ? each.records.map(({ rkey }) => rkey) : each.space))).toEqual(
        Object.keys(SPACE_COLLECTIONS).flatMap((type) => [keys, `${type}/self`]),
      );
    },
  );

  /** A space host's refusal of what comes after the first page. */
  const refuses = (error: string, status: number) => () => Response.json({ error }, { status });

  test.each([
    ["is not found from the second page on", refuses("RepoNotFound", 404), "not_found" as const],
    ["gets no answer from the second page on", refuses("InternalServerError", 503), "unavailable" as const],
    ["is refused from the second page on", refuses("NotAuthorized", 403), "forbidden" as const],
  ])("whose list %s are never whole in an export", async (_how, second, reason) => {
    const { pdsCall } = memberPds(full(0));
    const { reader } = await network(pdsCall, () => (query) => {
      if (query.get("collection") !== "sh.unset.card") return full(1)(query);
      return query.has("cursor") ? second() : Response.json({ records: [entry("a")], cursor: "1" });
    });
    const held = await spacesOf(createSpaceFinder(pdsCall), reader.list, ME);
    // Who is no longer let in keeps nothing of that space, not even what another collection gave before.
    expect(
      held.map((each) => (each.available ? each.records.filter(({ rkey }) => rkey === "a").length : each.space)),
    ).toEqual(
      Object.keys(SPACE_COLLECTIONS).flatMap((type) => [...(reason === "forbidden" ? [] : [1]), `${type}/self`]),
    );
    // Nobody else is told of a part: the list fails for the reason its host gave.
    expect(await reader.list(ME, space, FRIEND, "sh.unset.card")).toEqual({ ok: false, reason });
  });

  test("that are not found at the first page are nothing in an export, and nothing is missing", async () => {
    const { pdsCall } = memberPds(full(0));
    const { reader } = await network(pdsCall, () => refuses("RepoNotFound", 404));
    expect(await spacesOf(createSpaceFinder(pdsCall), reader.list, ME)).toEqual(
      Object.keys(SPACE_COLLECTIONS).map((type) => ({ space: `${type}/self`, available: true, records: [] })),
    );
  });

  test.each([
    ["without its content are in an export, which says some may be missing", {}, []],
    ["that is null are in an export with it, as null is a value", { value: null }, [["odd", null]]],
  ])("beside one %s", async (_what, content, odd) => {
    const { pdsCall } = memberPds(full(0));
    const { value: _, ...bare } = entry("odd");
    const { reader } = await network(pdsCall, () => (query) => {
      if (query.get("collection") === "sh.unset.fence") return full(1)(query);
      const isCard = query.get("collection") === "sh.unset.card";
      return Response.json({ records: isCard ? [entry("a"), { ...bare, ...content }, entry("b")] : [] });
    });
    const held = await spacesOf(createSpaceFinder(pdsCall), reader.list, ME);
    const records = [["a", {}], ...odd, ["b", {}], ["0", {}]];
    expect(held.map((each) => (each.available ? each.records.map(({ rkey, value }) => [rkey, value]) : null))).toEqual(
      Object.keys(SPACE_COLLECTIONS).flatMap(() => (odd.length === 0 ? [records, null] : [records])),
    );
  });

  test.each(unclear)(
    "in spaces whose own list %s are in an export, which says some spaces may be missing",
    async (_how, answers, count) => {
      const spaces: Pages = (query) => {
        const page = (key: string) => ({
          spaces: [{ space: `at:space/${ME}/${query.get("spaceType")}/${key}` }],
          cursor: "1",
        });
        const [first, second] = answers(page("a"), page("b"), { spaces: [] });
        return Response.json(query.has("cursor") ? second : first);
      };
      const { pdsCall } = memberPds(full(0), { spaces });
      const { reader } = await network(pdsCall, () => full(1));
      const held = await spacesOf(createSpaceFinder(pdsCall), reader.list, ME);
      expect(held.map(({ space, available }) => [space, available])).toEqual(
        Object.keys(SPACE_COLLECTIONS).flatMap((type) => [
          ...["a", "b"].slice(0, count).map((key) => [`${type}/${key}`, true]),
          [type, false],
        ]),
      );
    },
  );

  test("whose list ends in an empty cursor are whole to a reader who does not ask for a clear end", async () => {
    const { reader } = await network(
      memberPds(full(0)).pdsCall,
      () => () => Response.json({ records: [entry("a")], cursor: "" }),
    );
    expect(await reader.list(ME, space, FRIEND, "sh.unset.card")).toMatchObject({ ok: true, records: [{ rkey: "a" }] });
  });

  test.each([
    ["the time an export gives them is over", undefined, 200],
    ["the member has left", 200, 60_000],
  ])(
    "are asked for until %s: those read by then are in it, and it says that some are missing",
    async (_when, leaves, ms) => {
      const { pdsCall } = memberPds(full(0));
      const { asked, reader } = await network(pdsCall, () => async (query) => {
        if (query.get("collection") === "sh.unset.actor.page") return full(1)(query);
        await Bun.sleep(10);
        return Response.json({ records: [entry(`k${next(query)}`)], cursor: String(next(query)) });
      });
      const stop = leaves === undefined ? undefined : AbortSignal.timeout(leaves);
      const held = await spacesOf(createSpaceFinder(pdsCall), reader.list, ME, stop, ms);
      const pages = asked.length;
      const read = (each: (typeof held)[number]) =>
        each.available ? [...new Set(each.records.map(({ collection }) => collection))] : null;
      expect(held.map(read)).toEqual(
        Object.keys(SPACE_COLLECTIONS).flatMap(() => [["sh.unset.actor.page", "sh.unset.card"], null]),
      );
      await Bun.sleep(100);
      expect(asked.length).toBe(pages);
    },
  );

  test("take from one bound for a whole export", async () => {
    const { pdsCall } = memberPds(full(0));
    const small = await network(pdsCall, () => full(300));
    const held = await spacesOf(createSpaceFinder(pdsCall), small.reader.list, ME);
    expect(held.every((each) => each.available)).toBe(true);
    const large = await network(pdsCall, () => heavy);
    const refused = await spacesOf(createSpaceFinder(pdsCall), large.reader.list, ME);
    expect(refused.filter((each) => !each.available).map((each) => each.space)).toEqual(
      Object.keys(SPACE_COLLECTIONS).map((type) => `${type}/self`),
    );
    expect(large.asked.length).toBeLessThanOrEqual(54);
  });
});

describe("a list of followers near its limit", () => {
  const FOLLOWERS = `at:space/${ME}/sh.unset.space.followers/self`;
  const read = async (count: number) => {
    const page = (from: number) =>
      Array.from({ length: Math.min(100, count - from) }, (_, at) => ({
        did: `did:web:${from + at}.test`,
        read: true,
        write: false,
      }));
    const fetchHandler = async (path: string) => {
      const url = new URL(path, "https://pds.test");
      if (url.pathname.endsWith("listSpaces")) return Response.json({ spaces: [{ space: FOLLOWERS }] });
      const from = Number(url.searchParams.get("cursor") ?? "0");
      const members = page(from);
      return Response.json({ members, ...(from + 100 < count ? { cursor: String(from + 100) } : {}) });
    };
    const pdsCall = (async (_ctx: unknown, _did: unknown, op: PdsOperation<unknown>) => {
      try {
        return { kind: "ok", value: await op({ fetchHandler } as never, memberClient({ fetchHandler }, ME)) };
      } catch {
        return { kind: "pds_unreachable" };
      }
    }) as never;
    const warned: unknown[] = [];
    const lists = createMemberLists(pdsCall, { warn: (event, fields) => void warned.push([event, fields]) });
    const list = await lists.list(ME, "sh.unset.space.followers");
    return { ok: list.ok, warned };
  };

  test("is read, and logged from half the limit on with its size in whole thousands", async () => {
    expect(await read(4_999)).toEqual({ ok: true, warned: [] });
    expect(await read(5_000)).toEqual({ ok: true, warned: [["graph.list_long", { count: 5_000 }]] });
    expect(await read(9_876)).toEqual({ ok: true, warned: [["graph.list_long", { count: 9_000 }]] });
  });
});

describe("erasing what a member wrote", () => {
  const PEOPLE = Array.from(
    { length: 250 },
    (_, at) => `did:plc:${at.toString(5).replaceAll("0", "a").replaceAll("1", "b").padStart(24, "f")}`,
  );

  type Behaviour = {
    /** Which records a cursor leads to: those after a key, as in the reference PDS, or those after a position. */
    readonly pages?: "key" | "position";
    /** Answers a call about a space in the server's place, or keeps it waiting first. */
    readonly instead?: (call: string, space: string) => Promise<Response | undefined>;
    /** Answers a delete with 200 and keeps the record. */
    readonly keeps?: boolean;
    /** Carries out each first delete of a record and drops the connection before the answer. */
    readonly loses?: boolean;
    readonly silent?: boolean;
    /** The first entry it lists of these holds a value nested 5,000 levels deep. */
    readonly deep?: (at: string) => boolean;
    /** Another private space of theirs, which the PDS names on a second page of spaces, after an empty first one. */
    readonly second?: string;
    /** Runs once, after the first page of the public cards was answered. */
    readonly meanwhile?: (kept: Map<string, string[]>) => void;
    /** Runs once, as it is asked a second time what is in the first space: after the deletes there. */
    readonly late?: (kept: Map<string, string[]>) => void;
  };
  const DEEP: unknown = JSON.parse("[".repeat(5_000) + "]".repeat(5_000));
  const DELIVERY = "sh.unset.graph.delivery";
  const OWN = `at:space/${ME}/sh.unset.space.private/self`;
  const FOLLOWERS = `at:space/${ME}/sh.unset.space.followers/self`;
  const CARDS = `${ME} sh.unset.card`;
  const noticesTo = (did: string) => `at:space/${did}/sh.unset.space.inbox/self sh.unset.graph.notice`;

  /**
   * A PDS that keeps what it is given: `follows` of people and a notice in the inbox of each, and what `kept` adds, by
   * repo or space and collection. It answers no more than `world.calls` calls.
   */
  function store(behaviour: Behaviour = {}, more: Readonly<Record<string, readonly string[]>> = {}, follows = PEOPLE) {
    const kept = new Map<string, string[]>([[`${OWN} sh.unset.graph.follow`, [...follows]]]);
    for (const did of PEOPLE) kept.set(noticesTo(did), ["n1"]);
    for (const [at, rkeys] of Object.entries(more)) kept.set(at, [...rkeys]);
    const world = { calls: Number.POSITIVE_INFINITY, asked: 0, inboxes: [] as string[], listed: [] as string[] };
    let { meanwhile } = behaviour;
    let looks = 0;
    const lists = new Set([`${FOLLOWERS} members`]);
    const page = (at: string, query: URLSearchParams) => {
      const all = (kept.get(at) ?? []).toSorted();
      const after = query.get("cursor");
      const from =
        after === null
          ? 0
          : behaviour.pages === "position"
            ? Number(after)
            : all.filter((rkey) => rkey <= after).length;
      const rkeys = all.slice(from, from + 100);
      if (at === CARDS) {
        meanwhile?.(kept);
        meanwhile = undefined;
      }
      const cursor = behaviour.pages === "position" ? String(from + rkeys.length) : rkeys.at(-1);
      return { rkeys, ...(rkeys.length === 0 ? {} : { cursor }) };
    };
    const drop = (at: string, rkeys: readonly string[], gone: () => Response) => {
      const all = kept.get(at) ?? [];
      if (!rkeys.every((rkey) => all.includes(rkey))) return gone();
      if (behaviour.keeps !== true)
        kept.set(
          at,
          all.filter((rkey) => !rkeys.includes(rkey)),
        );
      if (behaviour.loses === true) throw new TypeError("connection reset");
      return Response.json({ results: [] });
    };
    const notFound = () => Response.json({ error: "RecordNotFound" }, { status: 400 });
    const fetchHandler = async (path: string, init: RequestInit) => {
      const url = new URL(path, "https://pds.test");
      const query = url.searchParams;
      const sent = await new Response(init.body).text();
      const body = (sent === "" ? {} : JSON.parse(sent)) as Record<string, unknown>;
      const writes = (body.writes ?? []) as { collection: string; rkey: string }[];
      world.asked += 1;
      if (world.asked > world.calls) return Response.json({ error: "InternalServerError" }, { status: 500 });
      const call = url.pathname.slice("/xrpc/com.atproto.".length);
      const instead = await behaviour.instead?.(
        call,
        typeof body.space === "string" ? body.space : (query.get("space") ?? ""),
      );
      if (instead !== undefined) return instead;
      switch (url.pathname.slice("/xrpc/com.atproto.".length)) {
        case "space.listSpaces": {
          const space = [OWN, FOLLOWERS].find((each) => each.includes(`/${query.get("spaceType")}/`));
          if (behaviour.second !== undefined && space === OWN) {
            if (query.get("cursor") === null) return Response.json({ spaces: [], cursor: "more" });
            return Response.json({ spaces: [{ space: OWN }, { space: behaviour.second }] });
          }
          return Response.json({ spaces: space === undefined ? [] : [{ space }] });
        }
        case "space.getSpace":
          return spaceAnswer(url.searchParams.get("space"));
        case "memberspace.listMembers": {
          const { rkeys, ...rest } = page(`${query.get("space")} members`, query);
          const more = behaviour.deep?.("members") === true ? { note: DEEP } : {};
          return Response.json({ members: rkeys.map((did) => ({ did, read: true, write: false, ...more })), ...rest });
        }
        case "space.listRecords": {
          if (query.get("collection") === null) {
            if ((looks += 1) === 2) behaviour.late?.(kept);
            const there = [...kept].filter(([at]) => at.startsWith(`${query.get("space")} `) && !lists.has(at));
            const records = there.flatMap(([at, rkeys]) =>
              rkeys.map((rkey) => ({ collection: at.slice(at.indexOf(" ") + 1), rkey, cid: CID })),
            );
            return Response.json({ records });
          }
          const at = `${query.get("space")} ${query.get("collection")}`;
          world.listed.push(at);
          const { rkeys, ...rest } = page(at, query);
          const deep = behaviour.deep?.(at) === true;
          const value = (rkey: string, index: number) => ({
            subject: rkey,
            ...(deep && index === 0 ? { note: DEEP } : {}),
          });
          return Response.json({
            records: rkeys.map((rkey, index) => ({ rkey, cid: CID, value: value(rkey, index) })),
            ...rest,
          });
        }
        case "repo.listRecords": {
          const { rkeys, ...rest } = page(`${ME} ${query.get("collection")}`, query);
          const records = rkeys.map((rkey) => ({
            uri: `at://${ME}/${query.get("collection")}/${rkey}`,
            cid: CID,
            value: {},
          }));
          return Response.json({ records, ...rest });
        }
        case "space.clearRecords": {
          world.inboxes.push(String(body.space));
          const there = [...kept.keys()].filter((at) => at.startsWith(`${String(body.space)} `));
          if (there.some((at) => at.endsWith(" com.example.note")))
            return Response.json({ error: "ScopeMissingError", message: "Missing required scope" }, { status: 403 });
          for (const at of there) kept.delete(at);
          // The PDS answers once it has told the owner's server, which may keep it waiting; it tells nobody of nothing.
          if (behaviour.silent === true && there.length > 0) throw new TypeError("connection reset");
          return Response.json({});
        }
        case "space.deleteRecord":
          return drop(`${String(body.space)} ${String(body.collection)}`, [String(body.rkey)], notFound);
        case "space.applyWrites":
          return drop(
            `${String(body.space)} ${writes[0]?.collection}`,
            writes.map(({ rkey }) => rkey),
            notFound,
          );
        case "repo.applyWrites":
          return drop(
            `${ME} ${writes[0]?.collection}`,
            writes.map(({ rkey }) => rkey),
            () => Response.json({ error: "InternalServerError" }, { status: 500 }),
          );
        default:
          return Response.json({
            handle: "me.test",
            did: ME,
            didDoc: {},
            collections: (kept.get(CARDS) ?? []).length > 0 ? ["sh.unset.card"] : [],
            handleIsCorrect: true,
          });
      }
    };
    const { pdsCall } = createPdsCall({
      client: {
        restore: async () => ({
          fetchHandler: (path: string, init: RequestInit) =>
            boundAtprotoFetch((_url, sent) => fetchHandler(path, sent ?? {}))(`https://pds.test${path}`, init),
        }),
      },
      attempt: (use) => use(),
      forgetGrant: async () => undefined,
      tokenSetRemains: async () => true,
      log: silent,
    });
    return {
      world,
      kept,
      pdsCall,
      left: () => [...kept].flatMap(([at, rkeys]) => (lists.has(at) ? [] : rkeys)).length,
    };
  }
  const keys = (count: number) => Array.from({ length: count }, (_, at) => `k${String(at).padStart(4, "0")}`);
  const full250 = { [CARDS]: keys(250), [`${OWN} community.lexicon.bookmarks.bookmark`]: keys(250) };

  test("reaches every private space of theirs, on whatever page it is named", async () => {
    const [other = ""] = PEOPLE;
    const second = `at:space/${ME}/sh.unset.space.private/3n3nuu23k2l2d`;
    const more = {
      ...full250,
      [`${second} community.lexicon.bookmarks.bookmark`]: keys(3),
      [`${second} sh.unset.graph.follow`]: [other],
    };
    const { pdsCall, left } = store({ second }, more, PEOPLE.slice(1));
    expect(await createMemberRecordsCleanup(pdsCall)(ME)).toBe("ok");
    expect(left()).toBe(0);
  });

  test("leaves nothing on a server that pages by position either", async () => {
    const { pdsCall, left } = store({ pages: "position" }, full250);
    expect(await createMemberRecordsCleanup(pdsCall)(ME)).toBe("ok");
    expect(left()).toBe(0);
  });

  test("also deletes what was written while it ran", async () => {
    const meanwhile = (kept: Map<string, string[]>) => kept.get(CARDS)?.unshift("a-written-before-the-first-page");
    const { pdsCall, left } = store({ meanwhile }, full250);
    expect(await createMemberRecordsCleanup(pdsCall)(ME)).toBe("ok");
    expect(left()).toBe(0);
  });

  test("deletes a record nested too deep for anything else to read", async () => {
    const { pdsCall, left } = store({ deep: (at) => at !== "members" && !at.endsWith(DELIVERY) }, full250);
    expect(await createMemberRecordsCleanup(pdsCall)(ME)).toBe("ok");
    expect(left()).toBe(0);
  });

  test("does not finish, and deletes nothing that names a correspondent, when one it cannot read may be missed", async () => {
    const [other = ""] = PEOPLE;
    const unsent = { [`${OWN} ${DELIVERY}`]: [other] };
    const deliveries = store({ deep: (at) => at.endsWith(DELIVERY) }, unsent, []);
    const all = deliveries.left();
    expect(await createMemberRecordsCleanup(deliveries.pdsCall)(ME)).toBe("failed");
    expect(deliveries.left()).toBe(all);

    const lists = store({ deep: (at) => at === "members" }, { [`${FOLLOWERS} members`]: [other] }, []);
    expect(await createMemberRecordsCleanup(lists.pdsCall)(ME)).toBe("failed");

    const readable = store({}, unsent, []);
    expect(await createMemberRecordsCleanup(readable.pdsCall)(ME)).toBe("ok");
    expect(readable.left()).toBe(all - 2);
  });

  // docs/decisions/0034: their place is another person's inbox, which is emptied whole.
  test.each(["sh.unset.friendship.request", "sh.unset.friendship.response"])(
    "deletes %s from the inboxes of others",
    async (collection) => {
      const [other = ""] = PEOPLE;
      const { pdsCall, left } = store(
        {},
        {
          ...full250,
          [`at:space/${other}/sh.unset.space.inbox/self ${collection}`]: keys(2),
        },
      );
      expect(await createMemberRecordsCleanup(pdsCall)(ME)).toBe("ok");
      expect(left()).toBe(0);
    },
  );

  test("lists again after a delete whose answer was lost", async () => {
    const { pdsCall, left } = store({ loses: true }, full250);
    expect(await createMemberRecordsCleanup(pdsCall)(ME)).toBe("ok");
    expect(left()).toBe(0);
  });

  test("is done in one try though the servers of the people it wrote to keep silent", async () => {
    const { pdsCall, left } = store({ silent: true }, {}, PEOPLE.slice(0, 20));
    expect(await createMemberRecordsCleanup(pdsCall)(ME)).toBe("ok");
    expect(left()).toBe(PEOPLE.length - 20);
  });

  test("fails on a server that still lists what it deleted", async () => {
    const { world, pdsCall } = store({ keeps: true }, full250, []);
    expect(await createMemberRecordsCleanup(pdsCall)(ME)).toBe("failed");
    expect(world.asked).toBeLessThan(20);
  });

  test("tries that run out of time get through a long list of followers, none of whose inboxes is cleared twice", async () => {
    const { world, pdsCall, left } = store({}, { [`${FOLLOWERS} members`]: PEOPLE }, []);
    const erase = createMemberRecordsCleanup(pdsCall);
    const tries: unknown[] = [];
    while (tries.at(-1) !== "ok" && tries.length < 8) {
      // Clearing 250 inboxes takes 250 calls, and a few to read the list.
      world.calls = world.asked + 125;
      tries.push(await erase(ME));
    }
    expect(tries).toEqual(["failed", "failed", "ok"]);
    // Those a try was cut off in are cleared again, eight at most each time.
    expect(world.inboxes.length).toBeLessThanOrEqual(PEOPLE.length + 2 * 8);
    expect(left()).toBe(0);
    const again = world.inboxes.length;
    world.calls = Number.POSITIVE_INFINITY;
    expect(await erase(ME)).toBe("ok");
    expect(world.inboxes.length).toBeGreaterThan(again);
  });

  const noteTo = (did: string) => noticesTo(did).replace("sh.unset.graph.notice", "com.example.note");

  test("asks every inbox again once an erasure is over, also one that had to leave something", async () => {
    const [follower, keeps] = PEOPLE as [string, string];
    const more = { [`${FOLLOWERS} members`]: [follower, keeps], [noteTo(keeps)]: ["theirs"] };
    const { kept, pdsCall } = store({}, more, []);
    const erase = createMemberRecordsCleanup(pdsCall);
    expect(await erase(ME)).toEqual({ left: 1 });
    // The member came back, wrote to the same person, and erases again within the hour.
    kept.set(noticesTo(follower), ["n2"]);
    expect(await erase(ME)).toEqual({ left: 1 });
    expect(kept.get(noticesTo(follower))).toBeUndefined();
  });

  test("asks an inbox again that a try cut short was done with, when the member wrote there since", async () => {
    const people = PEOPLE.slice(0, 20);
    const [first] = people as [string];
    const { world, kept, pdsCall } = store({}, { [`${FOLLOWERS} members`]: people }, []);
    const erase = createMemberRecordsCleanup(pdsCall);
    world.calls = 40;
    expect(await erase(ME)).toBe("failed");
    expect(kept.get(noticesTo(first))).toBeUndefined();
    kept.set(noticesTo(first), ["n2"]);
    kept.set(`${OWN} sh.unset.graph.friend`, [first]);
    world.calls = Number.POSITIVE_INFINITY;
    expect(await erase(ME)).toBe("ok");
    expect(kept.get(noticesTo(first))).toBeUndefined();
  });

  test("says that an inbox keeps something before the record that names whose it is goes", async () => {
    const [other] = PEOPLE as [string];
    const { world, kept, pdsCall } = store({}, { [noteTo(other)]: ["theirs"] });
    const named: boolean[] = [];
    const leaving = async () => void named.push((kept.get(`${OWN} sh.unset.graph.follow`) ?? []).includes(other));
    world.calls = 270;
    expect(await createMemberRecordsCleanup(pdsCall)(ME, undefined, leaving)).toBe("failed");
    expect(named).toEqual([true]);
    // Another copy of the API finds nothing that names them any more.
    world.calls = Number.POSITIVE_INFINITY;
    expect(await createMemberRecordsCleanup(pdsCall)(ME)).toBe("ok");
    expect(kept.get(noteTo(other))).toEqual(["theirs"]);
  });

  test("deletes nothing that names an inbox when that could not be put on record", async () => {
    const [other] = PEOPLE as [string];
    const { kept, pdsCall } = store({}, { [noteTo(other)]: ["theirs"] }, [other]);
    const leaving = () => Promise.reject(new Error("the database is away"));
    expect(await createMemberRecordsCleanup(pdsCall)(ME, undefined, leaving)).toBe("failed");
    expect(kept.get(`${OWN} sh.unset.graph.follow`)).toEqual([other]);
  });

  test.each([
    ["InvalidRequest", 400, "failed"],
    ["ScopeMissingError", 403, "refused"],
  ] as const)("ends with a failure at one inbox (%s) once the others are done with", async (error, status, answer) => {
    const [one, two] = PEOPLE as [string, string];
    const [asked, open] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let failing = true;
    const instead = async (_call: string, space: string) => {
      if (failing && space.includes(one)) return Response.json({ error, message: error }, { status });
      if (space.includes(two)) {
        asked.resolve();
        await open.promise;
      }
      return undefined;
    };
    const { world, pdsCall } = store(
      { instead },
      { [`${FOLLOWERS} members`]: [one, two], [noteTo(two)]: ["theirs"] },
      [],
    );
    let [said, answered] = [0, false];
    const leaving = async () => void (said += 1);
    const erase = createMemberRecordsCleanup(pdsCall);
    const trying = erase(ME, undefined, leaving).finally(() => (answered = true));
    await asked.promise;
    // Long enough for the failure of the other to be passed on.
    await Bun.sleep(50);
    expect(answered).toBe(false);
    open.resolve();
    expect(await trying).toBe(answer);
    const sent = world.asked;
    expect(said).toBe(1);
    await Bun.sleep(50);
    expect([world.asked, said]).toEqual([sent, 1]);
    // Neither counts as cleared by a try that failed.
    failing = false;
    expect(await erase(ME)).toEqual({ left: 1 });
  });

  test("puts nothing on record once its turn is lost; the next try does", async () => {
    const [other] = PEOPLE as [string];
    /** Loses the turn while the server keeps its `nth` answer to `call` waiting; how often each was put on record. */
    const lostAt = async (call: string, nth: number) => {
      const [asked, open] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      let calls = 0;
      const instead = async (each: string) => {
        if (each !== call || (calls += 1) !== nth) return undefined;
        asked.resolve();
        await open.promise;
        return undefined;
      };
      const { pdsCall } = store({ instead }, { [`${FOLLOWERS} members`]: [other], [noteTo(other)]: ["theirs"] }, []);
      const erase = createMemberRecordsCleanup(pdsCall);
      const lost = new AbortController();
      const said = { left: 0, begun: 0 };
      const leaving = async () => void (said.left += 1);
      const starting = async () => void (said.begun += 1);
      const trying = erase(ME, lost.signal, leaving, starting);
      await asked.promise;
      lost.abort();
      expect(await trying).toBe("failed");
      open.resolve();
      await Bun.sleep(50);
      const late = { ...said };
      expect(await erase(ME, undefined, leaving, starting)).toEqual({ left: 1 });
      return { late, then: said };
    };
    let deletes = 0;
    const count = async (call: string) => {
      if (call === "space.deleteRecord") deletes += 1;
      return undefined;
    };
    const counted = store({ instead: count }, { [`${FOLLOWERS} members`]: [other], [noteTo(other)]: ["theirs"] }, []);
    expect(await createMemberRecordsCleanup(counted.pdsCall)(ME)).toEqual({ left: 1 });
    expect(await lostAt("memberspace.listMembers", 1)).toEqual({
      late: { left: 0, begun: 0 },
      then: { left: 1, begun: 1 },
    });
    // The last delete at the inbox: what comes next is the note that something stays.
    expect(await lostAt("space.deleteRecord", deletes)).toEqual({
      late: { left: 0, begun: 1 },
      then: { left: 1, begun: 2 },
    });
  });

  test("says that it starts once, before the first delete, and deletes nothing when that could not be put on record", async () => {
    for (const only of [
      { [`${FOLLOWERS} members`]: PEOPLE.slice(0, 2) },
      { [`${OWN} sh.unset.graph.follow`]: ["names-nobody"] },
      { [`${FOLLOWERS} members`]: PEOPLE.slice(0, 20), [`${OWN} sh.unset.graph.mute`]: ["one"], [CARDS]: ["one"] },
      { [`${OWN} community.lexicon.bookmarks.bookmark`]: ["one"] },
      { [CARDS]: ["one"] },
    ]) {
      const refused = store({}, only, []);
      const all = refused.left();
      const starting = () => Promise.reject(new Error("the request is gone"));
      expect(await createMemberRecordsCleanup(refused.pdsCall)(ME, undefined, undefined, starting)).toBe("failed");
      expect([refused.left(), refused.world.inboxes]).toEqual([all, []]);

      const { pdsCall, left } = store({}, only, []);
      const before: number[] = [];
      const erase = createMemberRecordsCleanup(pdsCall);
      expect(await erase(ME, undefined, undefined, async () => void before.push(left()))).toBe("ok");
      expect(before).toEqual([all]);
    }
  });

  test("has not started on a server that does not answer, nor where nothing is left to delete", async () => {
    let started = 0;
    const starting = async () => void (started += 1);
    const { world, pdsCall } = store({}, {}, []);
    world.calls = 1;
    expect(await createMemberRecordsCleanup(pdsCall)(ME, undefined, undefined, starting)).toBe("failed");
    world.calls = Number.POSITIVE_INFINITY;
    const erase = createMemberRecordsCleanup(pdsCall);
    expect(await erase(ME)).toBe("ok");
    expect(await erase(ME, undefined, undefined, starting)).toBe("ok");
    expect(started).toBe(0);
  });

  test("reads the deliveries once, however many inboxes keep something", async () => {
    const reads: number[] = [];
    for (const many of [1, 40]) {
      const notes = Object.fromEntries(PEOPLE.slice(0, many).map((did) => [noteTo(did), ["theirs"]]));
      const { world, pdsCall } = store({}, notes);
      expect(await createMemberRecordsCleanup(pdsCall)(ME)).toEqual({ left: many });
      reads.push(world.listed.filter((at) => at.endsWith(` ${DELIVERY}`)).length);
    }
    expect(reads[1]).toBe(reads[0] as number);
  });

  test("is not done while a record that turned up late is there, and the next try deletes it", async () => {
    for (const at of [`${OWN} sh.unset.graph.mute`, `${OWN} community.lexicon.bookmarks.bookmark`, CARDS]) {
      const { pdsCall, left } = store({ late: (kept) => void kept.set(at, ["late"]) }, { [CARDS]: ["one"] });
      const erase = createMemberRecordsCleanup(pdsCall);
      expect(await erase(ME)).toBe("failed");
      expect(await erase(ME)).toBe("ok");
      expect(left()).toBe(0);
    }
  });

  test("goes on where it stopped, and is done only when nothing is left", async () => {
    const { world, pdsCall, left } = store();
    const erase = createMemberRecordsCleanup(pdsCall);
    expect(left()).toBe(500);
    // Each try gets 130 calls; clearing 250 inboxes takes 250, and a try with nothing left to delete about 70.
    const tries: unknown[] = [];
    while (tries.at(-1) !== "ok" && tries.length < 5) {
      world.calls = world.asked + 130;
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
