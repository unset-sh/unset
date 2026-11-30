// A card replace swaps on the CID the editor opened. A different CID, or no record, writes nothing.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../../domains/identity/index.ts";
import { replaceRecord, type PdsCall } from "./repo-record.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
const NEXT = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqj";
const AT = { collection: "sh.unset.card", rkey: "3jzfcijpj2z2a" };

describe("replaceRecord", () => {
  test("a different CID or a missing record does not put", async () => {
    const puts: unknown[] = [];
    const agent = {
      com: {
        atproto: {
          repo: {
            getRecord: async () => ({ data: { cid: CID, value: { text: "Shore" } } }),
            putRecord: async (params: unknown) => {
              puts.push(params);
              return { data: { cid: NEXT } };
            },
          },
        },
      },
    };
    const pdsCall: PdsCall = async (_ctx, _did, op) => ({ kind: "ok", value: await op(agent as never) });
    const stale = await replaceRecord(pdsCall, null, DID, AT, "bafyrei-other", { text: "Later" });
    expect(stale).toEqual({ kind: "ok", value: { kind: "conflict" } });
    const missing = {
      ...agent,
      com: {
        atproto: {
          repo: {
            ...agent.com.atproto.repo,
            getRecord: async () => {
              throw { error: "RecordNotFound" };
            },
          },
        },
      },
    };
    const absent = await replaceRecord(
      async (_ctx, _did, op) => ({ kind: "ok", value: await op(missing as never) }),
      null,
      DID,
      AT,
      CID,
      { text: "Later" },
    );
    expect(absent).toEqual({ kind: "ok", value: { kind: "conflict" } });
    expect(puts).toEqual([]);
  });

  test("a matching CID puts with that swap and returns the new CID", async () => {
    const puts: unknown[] = [];
    const agent = {
      com: {
        atproto: {
          repo: {
            getRecord: async () => ({ data: { cid: CID, value: { text: "Shore" } } }),
            putRecord: async (params: unknown) => {
              puts.push(params);
              return { data: { cid: NEXT } };
            },
          },
        },
      },
    };
    const pdsCall: PdsCall = async (_ctx, _did, op) => ({ kind: "ok", value: await op(agent as never) });
    const saved = await replaceRecord(pdsCall, null, DID, AT, CID, { text: "Later" });
    expect(saved).toEqual({ kind: "ok", value: { kind: "saved", cid: NEXT } });
    expect(puts).toEqual([
      {
        repo: DID,
        collection: AT.collection,
        rkey: AT.rkey,
        record: { text: "Later" },
        swapRecord: CID,
      },
    ]);
  });
});
