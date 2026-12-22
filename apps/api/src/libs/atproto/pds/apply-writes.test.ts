// One applyWrites is the commit, swapped on the repo head. The Agent sends whole records and has no
// per-record swapRecord, only the batch's swapCommit.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../../domains/identity/index.ts";
import { createCardRepo } from "./card-repo.ts";
import { applyRecordWrites, latestCommit, type PdsCall } from "./repo-record.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const NEXT = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqj";
const HEAD = "bafyreihead5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlq";
const CARD = { $type: "sh.unset.card", content: { $type: "sh.unset.md.defs#document", text: "Later" } };
const PAGE = {
  $type: "sh.unset.actor.page",
  cards: [{ uri: `at://${DID}/sh.unset.card/3jzfcijpj2z2c` }],
  createdAt: "2026-11-28T12:00:00.000Z",
};

describe("applyRecordWrites", () => {
  test("a create and a page update are one commit swapped on the head, and a text update does not include the page", async () => {
    const calls: unknown[] = [];
    const agent = {
      com: {
        atproto: {
          repo: {
            applyWrites: async (params: unknown) => {
              calls.push(params);
              const writes = (params as { writes: { rkey: string }[] }).writes;
              return {
                data: {
                  results: writes.map((write) => ({
                    $type: "com.atproto.repo.applyWrites#createResult",
                    uri: `at://${DID}/sh.unset.card/${write.rkey}`,
                    cid: NEXT,
                  })),
                },
              };
            },
          },
        },
      },
    };
    const pdsCall: PdsCall = async (_ctx, _did, op) => ({ kind: "ok", value: await op(agent as never) });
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
    const text = await applyRecordWrites(
      pdsCall,
      null,
      DID,
      [{ op: "update", collection: "sh.unset.card", rkey: "3jzfcijpj2z2a", record: CARD }],
      HEAD,
    );
    expect(text.kind).toBe("ok");
    expect(calls).toEqual([
      {
        repo: DID,
        writes: [
          {
            $type: "com.atproto.repo.applyWrites#create",
            collection: "sh.unset.card",
            rkey: "3jzfcijpj2z2c",
            value: CARD,
          },
          {
            $type: "com.atproto.repo.applyWrites#update",
            collection: "sh.unset.actor.page",
            rkey: "self",
            value: PAGE,
          },
        ],
        swapCommit: HEAD,
      },
      {
        repo: DID,
        writes: [
          {
            $type: "com.atproto.repo.applyWrites#update",
            collection: "sh.unset.card",
            rkey: "3jzfcijpj2z2a",
            value: CARD,
          },
        ],
        swapCommit: HEAD,
      },
    ]);
    expect(JSON.stringify(calls)).not.toContain("swapRecord");
  });

  test("a delete is sent with its collection and rkey and answers no record", async () => {
    const calls: unknown[] = [];
    const agent = {
      com: {
        atproto: {
          repo: {
            applyWrites: async (params: unknown) => {
              calls.push(params);
              return {
                data: {
                  results: [
                    { $type: "com.atproto.repo.applyWrites#deleteResult" },
                    {
                      $type: "com.atproto.repo.applyWrites#updateResult",
                      uri: `at://${DID}/sh.unset.actor.page/self`,
                      cid: NEXT,
                    },
                  ],
                },
              };
            },
          },
        },
      },
    };
    const pdsCall: PdsCall = async (_ctx, _did, op) => ({ kind: "ok", value: await op(agent as never) });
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
    expect(calls).toEqual([
      {
        repo: DID,
        writes: [
          { $type: "com.atproto.repo.applyWrites#delete", collection: "sh.unset.card", rkey: "3jzfcijpj2z2a" },
          {
            $type: "com.atproto.repo.applyWrites#update",
            collection: "sh.unset.actor.page",
            rkey: "self",
            value: PAGE,
          },
        ],
        swapCommit: HEAD,
      },
    ]);
  });

  test("a stale head is InvalidSwap, a conflict, and writes nothing further", async () => {
    let calls = 0;
    const agent = {
      com: {
        atproto: {
          repo: {
            applyWrites: async (params: { swapCommit?: string }) => {
              calls += 1;
              // The repo has moved past the head the save read.
              if (params.swapCommit !== NEXT) throw Object.assign(new Error("InvalidSwap"), { error: "InvalidSwap" });
              return { data: {} };
            },
          },
        },
      },
    };
    const pdsCall: PdsCall = async (_ctx, _did, op) => ({ kind: "ok", value: await op(agent as never) });
    const conflict = await applyRecordWrites(
      pdsCall,
      null,
      DID,
      [{ op: "update", collection: "sh.unset.card", rkey: "3jzfcijpj2z2a", record: CARD }],
      HEAD,
    );
    expect(conflict).toEqual({ kind: "ok", value: { kind: "conflict" } });
    expect(calls).toBe(1);
  });

  test("session_ended is returned and the commit is not retried", async () => {
    let calls = 0;
    const pdsCall: PdsCall = async () => {
      calls += 1;
      return { kind: "auth_dead" };
    };
    const ended = await applyRecordWrites(
      pdsCall,
      null,
      DID,
      [{ op: "update", collection: "sh.unset.card", rkey: "3jzfcijpj2z2a", record: CARD }],
      HEAD,
    );
    expect(ended).toEqual({ kind: "auth_dead" });
    expect(calls).toBe(1);
  });

  test("an accepted commit whose results cannot be read is unconfirmed, not unsaved", async () => {
    const agent = { com: { atproto: { repo: { applyWrites: async () => ({ data: { results: [] } }) } } } };
    const pdsCall: PdsCall = async (_ctx, _did, op) => ({ kind: "ok", value: await op(agent as never) });
    const unread = await applyRecordWrites(
      pdsCall,
      null,
      DID,
      [{ op: "create", collection: "sh.unset.card", rkey: "3jzfcijpj2z2c", record: CARD }],
      HEAD,
    );
    expect(unread).toEqual({ kind: "ok", value: { kind: "unconfirmed" } });
  });

  test("the head is the latest commit's CID", async () => {
    const asked: unknown[] = [];
    const agent = {
      com: {
        atproto: {
          sync: {
            getLatestCommit: async (params: unknown) => {
              asked.push(params);
              return { data: { cid: HEAD, rev: "3jzfcijpj2z2a" } };
            },
          },
        },
      },
    };
    const pdsCall: PdsCall = async (_ctx, _did, op) => ({ kind: "ok", value: await op(agent as never) });
    expect(await latestCommit(pdsCall, null, DID)).toEqual({ kind: "ok", value: { cid: HEAD, rev: "3jzfcijpj2z2a" } });
    expect(asked).toEqual([{ did: DID }]);
  });
});

describe("the card repo's commit", () => {
  const write = [{ op: "update", collection: "sh.unset.card", rkey: "3jzfcijpj2z2a", record: CARD }] as const;

  test("a 401, a 403 scope refusal, a 429 or a lock timeout wrote nothing; a timeout or 5xx may have landed", async () => {
    const cases = [
      [{ kind: "auth_dead" }, "session_ended"],
      [{ kind: "scope_missing" }, "scope_missing"],
      [{ kind: "transient", code: "pds_rate_limited" }, "pds_unreachable"],
      [{ kind: "transient", code: "lock_timeout" }, "pds_unreachable"],
      [{ kind: "transient", code: "pds_unavailable" }, "unconfirmed"],
    ] as const;
    for (const [answer, failure] of cases) {
      const repo = createCardRepo(async () => answer);
      expect(await repo.applyWrites(DID, write, HEAD)).toEqual({ ok: false, failure });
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
