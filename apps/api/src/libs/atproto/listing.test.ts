// How much of a server's answers one read takes. The servers here are hostile or very full; the calls, the session and
// the readers are the real ones over a fake network.
import { describe, expect, test } from "bun:test";
import { P256Keypair } from "@atproto/crypto";
import { spacesOf } from "../../domains/account/export.ts";
import { createGraph, type GraphPorts } from "../../domains/graph/graph.ts";
import type { Did } from "../../domains/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import { createCardRepo } from "./pds/card-repo.ts";
import { createPdsCall } from "./pds/pds-call.ts";
import {
  createForeignSpaceWrites,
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
type Pages = (query: URLSearchParams) => Response;
const LISTINGS = ["repo.listRecords", "space.listRecords", "memberspace.listMembers"];

/** The member's own PDS, whose listings `pages` answers, and how many pages were asked for. */
function memberPds(pages: Pages) {
  const asked = { pages: 0 };
  const fetchHandler = async (path: string) => {
    const url = new URL(path, "https://pds.test");
    const method = url.pathname.slice("/xrpc/com.atproto.".length);
    if (method === "space.listSpaces") {
      return Response.json({ spaces: [{ space: `at:space/${ME}/${url.searchParams.get("spaceType")}/self` }] });
    }
    if (method === "space.getDelegationToken") return Response.json({ token: "delegation" });
    if (LISTINGS.includes(method)) {
      asked.pages += 1;
      // A read without a bound must fail the test, not hang it.
      if (asked.pages > 300) return Response.json({}, { status: 501 });
      return pages(url.searchParams);
    }
    if (method === "space.getRecord") return Response.json({ error: "RecordNotFound" }, { status: 400 });
    return Response.json({ uri: `at://${ME}/sh.unset.graph.declaration/self`, cid: CID });
  };
  const { pdsCall } = createPdsCall({
    client: { restore: async () => ({ fetchHandler }) },
    endSessions: async () => undefined,
    tokenSetRemains: async () => true,
    log: silent,
  });
  return { asked, pdsCall };
}

/** A reader whose network holds `writers` in the member's inbox and answers their listings with `pages`. */
async function network(pdsCall: ReturnType<typeof memberPds>["pdsCall"], pages: (repo: Did) => Pages) {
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
      if (method === "listWriters") return Response.json({ repos: [{ repo: STRANGER }, { repo: FRIEND }] });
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
