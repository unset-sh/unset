// One applyWrites is the commit. @atproto/api 0.30.3 sends whole records and no per-record swapRecord.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../../domains/identity/index.ts";
import { applyRecordWrites, type PdsCall } from "./repo-record.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const NEXT = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqj";
const CARD = { $type: "sh.unset.card", content: { $type: "sh.unset.md.defs#document", text: "Later" } };
const PAGE = { $type: "sh.unset.actor.page", cards: [{ uri: `at://${DID}/sh.unset.card/3jzfcijpj2z2c` }], createdAt: "2026-11-28T12:00:00.000Z" };

describe("applyRecordWrites", () => {
  test("a create and a page update are one commit, and a text update does not include the page", async () => {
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
    const created = await applyRecordWrites(pdsCall, null, DID, [
      { op: "create", collection: "sh.unset.card", rkey: "3jzfcijpj2z2c", record: CARD },
      { op: "update", collection: "sh.unset.actor.page", rkey: "self", record: PAGE },
    ]);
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
    const text = await applyRecordWrites(pdsCall, null, DID, [
      { op: "update", collection: "sh.unset.card", rkey: "3jzfcijpj2z2a", record: CARD },
    ]);
    expect(text.kind).toBe("ok");
    expect(calls).toEqual([
      {
        repo: DID,
        writes: [
          { $type: "com.atproto.repo.applyWrites#create", collection: "sh.unset.card", rkey: "3jzfcijpj2z2c", value: CARD },
          { $type: "com.atproto.repo.applyWrites#update", collection: "sh.unset.actor.page", rkey: "self", value: PAGE },
        ],
      },
      {
        repo: DID,
        writes: [
          { $type: "com.atproto.repo.applyWrites#update", collection: "sh.unset.card", rkey: "3jzfcijpj2z2a", value: CARD },
        ],
      },
    ]);
    expect(JSON.stringify(calls)).not.toContain("swapRecord");
  });

  test("InvalidSwap is a conflict and writes nothing further", async () => {
    let calls = 0;
    const agent = {
      com: {
        atproto: {
          repo: {
            applyWrites: async () => {
              calls += 1;
              throw { error: "InvalidSwap" };
            },
          },
        },
      },
    };
    const pdsCall: PdsCall = async (_ctx, _did, op) => ({ kind: "ok", value: await op(agent as never) });
    const conflict = await applyRecordWrites(pdsCall, null, DID, [
      { op: "update", collection: "sh.unset.card", rkey: "3jzfcijpj2z2a", record: CARD },
    ]);
    expect(conflict).toEqual({ kind: "ok", value: { kind: "conflict" } });
    expect(calls).toBe(1);
  });

  test("session_ended is returned and the commit is not retried", async () => {
    let calls = 0;
    const pdsCall: PdsCall = async () => {
      calls += 1;
      return { kind: "auth_dead" };
    };
    const ended = await applyRecordWrites(pdsCall, null, DID, [
      { op: "update", collection: "sh.unset.card", rkey: "3jzfcijpj2z2a", record: CARD },
    ]);
    expect(ended).toEqual({ kind: "auth_dead" });
    expect(calls).toBe(1);
  });
});
