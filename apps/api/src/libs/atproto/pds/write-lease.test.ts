// A write under a lease (pds-call.ts `underLease`), through the real adapters over a PDS that holds one call: the lease is
// asked for just before each request that writes, so one lost while the adapter looks for a space, or waits to try again,
// stops there.
import { spaceAnswer } from "../test-space-rules.ts";
import { describe, expect, test } from "bun:test";
import type { Did } from "../../../shared/identity/index.ts";
import { StoreError } from "../../../shared/store-error.ts";
import { createCardRepo } from "./card-repo.ts";
import { createPdsCall, underLease } from "./pds-call.ts";
import type { PdsCall } from "./repo-record.ts";
import {
  createForeignSpaceWrites,
  createMemberLists,
  createPrivateRecords,
  createPublicRecords,
  createSpaceCardRepo,
} from "./space-repo.ts";
import { renewingPds, sessionOver } from "./test-session.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const FRIENDS = "sh.unset.space.friends";
const CARD = "sh.unset.card";
const KEY = "3jzfcijpj2z2a";
const HEAD = "bafyreidfayvfuwqa7qlnopdjiqrxzs6blmoeu4rujcjtnci5beludirz2a";
const record = { $type: CARD, content: { $type: "sh.unset.md.defs#document", text: "Later" } };
const silent = { info: () => undefined, warn: () => undefined, error: () => undefined, logError: () => undefined };

/** A PDS where the lease goes with the answer to `loses`, with or without the member's space there. */
function pds({ loses, spaces = true, status = 200 }: { loses?: string; spaces?: boolean; status?: number } = {}) {
  let held = true;
  const asked: Did[] = [];
  const writes: string[] = [];
  const { pdsCall } = createPdsCall({
    client: {
      restore: async () =>
        sessionOver(async (url, init) => {
          const nsid = url.pathname.slice("/xrpc/".length);
          const isWrite = init.method?.toUpperCase() === "POST";
          if (isWrite) writes.push(nsid);
          if (nsid === loses) held = false;
          if (nsid === "com.atproto.space.listSpaces")
            return Response.json({
              spaces: spaces ? [{ space: `at:space/${DID}/${url.searchParams.get("spaceType")}/self` }] : [],
            });
          if (nsid === "com.atproto.space.getSpace") return spaceAnswer(url.searchParams.get("space"));
          if (nsid === "com.atproto.space.createSpace")
            return Response.json({ space: `at:space/${DID}/${FRIENDS}/self` });
          if (!isWrite) return Response.json({ error: "RepoNotFound", message: "no repo" }, { status: 400 });
          return Response.json(status === 200 ? {} : { error: "InternalServerError" }, { status });
        }),
    },
    attempt: (use) => use(),
    forgetGrant: async () => undefined,
    tokenSetRemains: async () => true,
    log: silent,
  });
  const lease = {
    stillHeld: async (did: Did) => {
      asked.push(did);
      return held;
    },
  };
  return { pdsCall, call: underLease(pdsCall, lease), writes, asked };
}

const UNREACHABLE = { ok: false, failure: "pds_unreachable" } as const;
const LIST_SPACES = "com.atproto.space.listSpaces";
const PUT_MEMBERS = "com.atproto.memberspace.putMembers";

describe("a lease lost while the adapter looks for the space", () => {
  test.each<[string, (call: PdsCall) => Promise<unknown>]>([
    ["admits nobody", (call) => createMemberLists(call, silent).add(DID, FRIENDS, [OTHER])],
    ["bars nobody", (call) => createMemberLists(call, silent).bar(DID, [OTHER])],
    ["takes nobody off", (call) => createMemberLists(call, silent).remove(DID, FRIENDS, [OTHER])],
    ["announces no inbox", (call) => createMemberLists(call, silent).ensure(DID, "sh.unset.space.inbox")],
    ["puts no record", (call) => createPrivateRecords(call).put(DID, CARD, KEY, record)],
    ["deletes no record", (call) => createPrivateRecords(call).remove(DID, CARD, KEY)],
  ])("%s", async (_what, write) => {
    const { call, writes } = pds({ loses: LIST_SPACES });
    expect(await write(call)).toEqual(UNREACHABLE);
    expect(writes).toEqual([]);
  });

  test("makes no space either", async () => {
    const { call, writes } = pds({ loses: LIST_SPACES, spaces: false });
    expect(await createMemberLists(call, silent).add(DID, FRIENDS, [OTHER])).toEqual(UNREACHABLE);
    expect(writes).toEqual([]);
  });

  test("saves no private page", async () => {
    const { call, writes } = pds({ loses: "com.atproto.space.getLatestCommit" });
    const saved = await createSpaceCardRepo(call).applyWrites(
      DID,
      [{ op: "create", collection: CARD, rkey: KEY, record }],
      "none",
    );
    expect(saved.ok).toBe(false);
    expect(writes).toEqual([]);
  });
});

test("a lease lost once the space was made admits nobody to it", async () => {
  const { call, writes } = pds({ loses: "com.atproto.space.createSpace", spaces: false });
  expect(await createMemberLists(call, silent).add(DID, FRIENDS, [OTHER])).toEqual(UNREACHABLE);
  expect(writes).toEqual(["com.atproto.space.createSpace"]);
});

test.each<[string, string, (call: PdsCall) => Promise<unknown>]>([
  ["member list", PUT_MEMBERS, (call) => createMemberLists(call, silent).add(DID, FRIENDS, [OTHER])],
  [
    "record in another's inbox",
    "com.atproto.space.putRecord",
    (call) => createForeignSpaceWrites(call).put(DID, `at:space/${OTHER}/sh.unset.space.inbox/self`, CARD, KEY, record),
  ],
  [
    "public record",
    "com.atproto.repo.putRecord",
    (call) => createPublicRecords(call).put(DID, "sh.unset.graph.follow", OTHER, {}),
  ],
])("a write to a %s that failed is not sent again once its lease is lost", async (_what, nsid, write) => {
  const { call, writes } = pds({ loses: nsid, status: 503 });
  expect(await write(call)).toEqual(UNREACHABLE);
  expect(writes).toEqual([nsid]);
});

test.each([
  ["goes out once they are renewed while its lease is held", true],
  ["never leaves once its lease is lost while they are renewed, and the new ones are kept", false],
])("a write that waits for the member's credentials %s", async (_what, keeps) => {
  const { pdsCall, writes, reached, release, refreshToken } = await renewingPds(FRIENDS);
  let held = true;
  const call = underLease(pdsCall, { stillHeld: async () => held });
  const admitted = createMemberLists(call, silent).add(DID, FRIENDS, [OTHER]);
  await reached;
  held = keeps;
  release();
  expect((await admitted).ok).toBe(keeps);
  expect(writes).toEqual(keeps ? [PUT_MEMBERS] : []);
  expect(refreshToken()).toBe("rt-1-1");
});

test("a public page is saved while its member's lease is held, and not after", async () => {
  const save = (call: PdsCall) =>
    createCardRepo(call).applyWrites(DID, [{ op: "create", collection: CARD, rkey: KEY, record }], HEAD);
  const { pdsCall, call, writes, asked } = pds();
  await save(call);
  expect({ writes, asked }).toEqual({ writes: ["com.atproto.repo.applyWrites"], asked: [DID] });
  expect((await save(underLease(pdsCall, { stillHeld: async () => false }))).ok).toBe(false);
  expect(writes).toHaveLength(1);
});

test("a lease nobody can vouch for counts as lost, and reads need none", async () => {
  const { pdsCall, writes } = pds();
  const unknown = underLease(pdsCall, { stillHeld: () => Promise.reject(new Error("postgres is away")) });
  expect(await createMemberLists(unknown, silent).add(DID, FRIENDS, [OTHER])).toEqual(UNREACHABLE);
  expect(writes).toEqual([]);
  expect((await createPrivateRecords(unknown).get(DID, CARD, KEY)).ok).toBe(true);
});

test.each([
  ["goes out on the session of a newer sign-in while its lease is held", true],
  ["is not sent on the session of a newer sign-in once its lease is lost", false],
])("a write %s", async (_what, keeps) => {
  let restored = 0;
  let held = true;
  const writes: string[] = [];
  const { pdsCall } = createPdsCall({
    client: {
      restore: async () => {
        const newer = ++restored > 1;
        if (newer) held = keeps;
        if (!newer) return { fetchHandler: () => Promise.reject(new StoreError("store.superseded")) };
        return sessionOver(async (at) => {
          writes.push(at.pathname);
          return Response.json({ uri: `at://${DID}/sh.unset.graph.follow/${OTHER}`, cid: HEAD });
        });
      },
    },
    attempt: (use) => use(),
    forgetGrant: async () => undefined,
    tokenSetRemains: async () => true,
    log: silent,
  });
  const put = createPublicRecords(underLease(pdsCall, { stillHeld: async () => held })).put;
  expect((await put(DID, "sh.unset.graph.follow", OTHER, {})).ok).toBe(keeps);
  expect(writes).toEqual(keeps ? ["/xrpc/com.atproto.repo.putRecord"] : []);
});
