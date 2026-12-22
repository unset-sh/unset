// One applyWrites is the commit, swapped on the repo head: the batch has a swapCommit and no per-record swapRecord. The
// client is the official one over a fake fetchHandler, so each request and each error is the library's own.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../../domains/identity/index.ts";
import { createCardRepo } from "./card-repo.ts";
import { createPdsCall } from "./pds-call.ts";
import { applyRecordWrites, latestCommit } from "./repo-record.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const NEXT = "bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm";
const HEAD = "bafyreidfayvfuwqa7qlnopdjiqrxzs6blmoeu4rujcjtnci5beludirz2a";
const REV = "3jzfcijpj2z2a";
const CARD = { $type: "sh.unset.card", content: { $type: "sh.unset.md.defs#document", text: "Later" } };
const PAGE = {
  $type: "sh.unset.actor.page",
  cards: [{ uri: `at://${DID}/sh.unset.card/3jzfcijpj2z2c` }],
  createdAt: "2026-11-28T12:00:00.000Z",
};
const TEXT = [{ op: "update", collection: "sh.unset.card", rkey: "3jzfcijpj2z2a", record: CARD }] as const;

/** A PDS that gives `answer` to every request, and what it was sent. */
function pds(answer: unknown, status = 200) {
  const sent: { path: string; body: unknown }[] = [];
  const { pdsCall } = createPdsCall({
    client: {
      restore: async () => ({
        async fetchHandler(path: string, init: RequestInit) {
          sent.push({ path, body: await new Response(init.body ?? "null").json() });
          return Response.json(answer, { status });
        },
      }),
    },
    attempt: (use) => use(),
    endSessions: async () => undefined,
    tokenSetRemains: async () => true,
    log: { info: () => undefined, warn: () => undefined, error: () => undefined, logError: () => undefined },
  });
  return { pdsCall, sent };
}
const commit = { cid: NEXT, rev: REV };
const DELETED = { $type: "com.atproto.repo.applyWrites#deleteResult" };
const ELSEWHERE = `at://did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/sh.unset.card/${TEXT[0].rkey}`;
const result = (kind: "create" | "update", collection: string, rkey: string) => ({
  $type: `com.atproto.repo.applyWrites#${kind}Result`,
  uri: `at://${DID}/${collection}/${rkey}`,
  cid: NEXT,
  validationStatus: "unknown",
});
const write = (kind: "create" | "update" | "delete", collection: string, rkey: string, value?: unknown) => ({
  $type: `com.atproto.repo.applyWrites#${kind}`,
  collection,
  rkey,
  ...(value === undefined ? {} : { value }),
});

describe("applyRecordWrites", () => {
  test("a create and a page update are one commit swapped on the head", async () => {
    const { pdsCall, sent } = pds({
      commit,
      results: [result("create", "sh.unset.card", "3jzfcijpj2z2c"), result("update", "sh.unset.actor.page", "self")],
    });
    const created = await applyRecordWrites(
      pdsCall,
      null,
      DID,
      [
        { op: "create", collection: "sh.unset.card", rkey: "3jzfcijpj2z2c", record: CARD },
        { op: "update", collection: "sh.unset.actor.page", rkey: "self", record: PAGE },
      ],
      HEAD,
    );
    expect(created).toEqual({
      kind: "ok",
      value: {
        kind: "saved",
        records: [
          { rkey: "3jzfcijpj2z2c", cid: NEXT },
          { rkey: "self", cid: NEXT },
        ],
      },
    });
    expect(sent).toEqual([
      {
        path: "/xrpc/com.atproto.repo.applyWrites",
        body: {
          repo: DID,
          writes: [
            write("create", "sh.unset.card", "3jzfcijpj2z2c", CARD),
            write("update", "sh.unset.actor.page", "self", PAGE),
          ],
          swapCommit: HEAD,
        },
      },
    ]);
  });

  test("a text update does not include the page", async () => {
    const { pdsCall, sent } = pds({ commit, results: [result("update", "sh.unset.card", "3jzfcijpj2z2a")] });
    const text = await applyRecordWrites(pdsCall, null, DID, TEXT, HEAD);
    expect(text).toMatchObject({ kind: "ok", value: { kind: "saved" } });
    expect(sent.map(({ body }) => body)).toEqual([
      { repo: DID, writes: [write("update", "sh.unset.card", "3jzfcijpj2z2a", CARD)], swapCommit: HEAD },
    ]);
  });

  test("a delete is sent with its collection and rkey and answers no record", async () => {
    const { pdsCall, sent } = pds({
      commit,
      results: [
        { $type: "com.atproto.repo.applyWrites#deleteResult" },
        result("update", "sh.unset.actor.page", "self"),
      ],
    });
    const deleted = await applyRecordWrites(
      pdsCall,
      null,
      DID,
      [
        { op: "delete", collection: "sh.unset.card", rkey: "3jzfcijpj2z2a" },
        { op: "update", collection: "sh.unset.actor.page", rkey: "self", record: PAGE },
      ],
      HEAD,
    );
    expect(deleted).toEqual({ kind: "ok", value: { kind: "saved", records: [{ rkey: "self", cid: NEXT }] } });
    expect(sent.map(({ body }) => body)).toEqual([
      {
        repo: DID,
        writes: [
          write("delete", "sh.unset.card", "3jzfcijpj2z2a"),
          write("update", "sh.unset.actor.page", "self", PAGE),
        ],
        swapCommit: HEAD,
      },
    ]);
  });

  test("a stale head is InvalidSwap, a conflict, and is sent once", async () => {
    const { pdsCall, sent } = pds({ error: "InvalidSwap", message: "Commit was at another head" }, 400);
    expect(await applyRecordWrites(pdsCall, null, DID, TEXT, HEAD)).toEqual({
      kind: "ok",
      value: { kind: "conflict" },
    });
    expect(sent).toHaveLength(1);
  });

  test("a 5xx says nothing of the commit, which is not sent again", async () => {
    const { pdsCall, sent } = pds({ error: "InternalServerError" }, 500);
    expect(await applyRecordWrites(pdsCall, null, DID, TEXT, HEAD)).toEqual({
      kind: "transient",
      code: "pds_unavailable",
    });
    expect(sent).toHaveLength(1);
  });

  test("a refusal the PDS documents wrote nothing", async () => {
    const { pdsCall } = pds({ error: "InvalidRequest", message: "Too many writes" }, 400);
    expect(await applyRecordWrites(pdsCall, null, DID, TEXT, HEAD)).toEqual({
      kind: "rejected",
      xrpcError: "InvalidRequest",
      status: 400,
    });
  });

  // Each of WROTE_NOTHING in pds-errors.ts, and the same name where that PDS never gives it.
  test.each([
    ["InvalidRequest", 400, 409],
    ["InvalidToken", 400, 401],
    ["BlobNotFound", 400, 404],
    ["InvalidMimeType", 400, 415],
    ["InvalidSize", 400, 413],
    ["AuthenticationRequired", 401, 403],
    ["AuthMissing", 401, 400],
    ["AccountTakedown", 401, 403],
    ["AccountDeactivated", 401, 403],
    ["invalid_token", 401, 400],
    ["invalid_dpop_proof", 401, 400],
    ["use_dpop_nonce", 401, 400],
    ["AccountNotFound", 403, 401],
    ["PayloadTooLarge", 413, 400],
    ["PayloadTooLargeError", 413, 500],
    ["UnsupportedMediaType", 415, 400],
    ["UnsupportedMediaTypeError", 415, 500],
  ])("%s wrote nothing under a %i, and says nothing of the commit under a %i", async (error, documented, other) => {
    const save = (status: number) => createCardRepo(pds({ error }, status).pdsCall).applyWrites(DID, TEXT, HEAD);
    expect(await save(documented)).toEqual({ ok: false, failure: "failed" });
    expect(await save(other)).toEqual({ ok: false, failure: "unconfirmed" });
  });

  test.each([
    ["a bare 408", "Request Timeout", 408],
    ["a named 408", { error: "RequestTimeout" }, 408],
    ["a bare 400", "Bad Request", 400],
    ["a 409 that is no swap", { error: "Conflict" }, 409],
    ["a 429", { error: "RateLimitExceeded" }, 429],
    ["a refused swap under a 5xx", { error: "InvalidSwap" }, 503],
    ["a refused swap under a 429", { error: "InvalidSwap" }, 429],
  ])("%s says nothing of the commit, which is not sent again", async (_what, answer, status) => {
    const { pdsCall, sent } = pds(answer, status);
    expect(await createCardRepo(pdsCall).applyWrites(DID, TEXT, HEAD)).toEqual({ ok: false, failure: "unconfirmed" });
    expect(sent).toHaveLength(1);
  });

  test.each([
    ["none", { commit, results: [] }],
    ["one of another record", { commit, results: [result("update", "sh.unset.card", "3jzfcijpj2z2c")] }],
    ["one of another collection", { commit, results: [result("update", "sh.unset.actor.page", TEXT[0].rkey)] }],
    [
      "one of another repo",
      { commit, results: [{ ...result("update", "sh.unset.card", TEXT[0].rkey), uri: ELSEWHERE }] },
    ],
    ["one of a create", { commit, results: [result("create", "sh.unset.card", TEXT[0].rkey)] }],
    ["one of a deletion", { commit, results: [DELETED] }],
    ["no list at all", { commit }],
  ])("an accepted commit whose results are %s is unconfirmed, not unsaved", async (_what, answer) => {
    const { pdsCall } = pds(answer);
    expect(await applyRecordWrites(pdsCall, null, DID, TEXT, HEAD)).toEqual({
      kind: "ok",
      value: { kind: "unconfirmed" },
    });
  });

  test("a deletion answered as anything but a deletion is unconfirmed", async () => {
    const gone = [{ op: "delete", collection: "sh.unset.card", rkey: TEXT[0].rkey }] as const;
    const updated = pds({ commit, results: [result("update", "sh.unset.card", TEXT[0].rkey)] });
    expect(await applyRecordWrites(updated.pdsCall, null, DID, gone, HEAD)).toEqual({
      kind: "ok",
      value: { kind: "unconfirmed" },
    });
    const deleted = pds({ commit, results: [DELETED] });
    expect(await applyRecordWrites(deleted.pdsCall, null, DID, gone, HEAD)).toEqual({
      kind: "ok",
      value: { kind: "saved", records: [] },
    });
  });

  test("an accepted commit whose answer breaks the contract is unconfirmed to the card repo", async () => {
    const { pdsCall, sent } = pds({ commit, results: [{ ...result("update", "sh.unset.card", REV), cid: 7 }] });
    expect(await createCardRepo(pdsCall).applyWrites(DID, TEXT, HEAD)).toEqual({ ok: false, failure: "unconfirmed" });
    expect(sent).toHaveLength(1);
  });

  test("the head is the latest commit's CID", async () => {
    const { pdsCall, sent } = pds({ cid: HEAD, rev: REV });
    expect(await latestCommit(pdsCall, null, DID)).toEqual({ kind: "ok", value: { cid: HEAD, rev: REV } });
    expect(sent[0]?.path).toBe(
      `/xrpc/com.atproto.sync.getLatestCommit?${new URLSearchParams({ did: DID }).toString()}`,
    );
  });
});

describe("the card repo's commit", () => {
  test("an ended session, a missing scope and a call that says so wrote nothing; any other may have landed", async () => {
    const cases = [
      [{ kind: "auth_dead" }, "session_ended"],
      [{ kind: "scope_missing" }, "scope_missing"],
      [{ kind: "transient", code: "pds_rate_limited" }, "unconfirmed"],
      [{ kind: "transient", code: "lock_timeout", wroteNothing: "not_sent" }, "pds_unreachable"],
      [{ kind: "transient", code: "pds_unavailable", wroteNothing: "refused" }, "failed"],
      [{ kind: "transient", code: "pds_unavailable" }, "unconfirmed"],
    ] as const;
    for (const [answer, failure] of cases) {
      const repo = createCardRepo(async () => answer);
      expect(await repo.applyWrites(DID, TEXT, HEAD)).toEqual({ ok: false, failure });
    }
  });

  test("two rkeys allocated in a row are distinct TIDs, in order", () => {
    const repo = createCardRepo(async () => ({ kind: "transient", code: "pds_unavailable" }));
    const first = repo.allocateRkey();
    const second = repo.allocateRkey();
    expect(first).toMatch(/^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/);
    expect(second > first).toBe(true);
  });
});
