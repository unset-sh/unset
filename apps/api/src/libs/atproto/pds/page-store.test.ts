// The main page's store: the member's sh.unset.actor.page record under "self", over a stand-in agent.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../../domains/identity/index.ts";
import { createPageStore } from "./page-store.ts";
import type { PdsCall } from "./repo-record.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";

describe("the main page's store", () => {
  test("reads and writes sh.unset.actor.page/self, swapping on the CID it read", async () => {
    const calls: unknown[] = [];
    const agent = {
      com: {
        atproto: {
          repo: {
            getRecord: async (params: unknown) => {
              calls.push(["get", params]);
              return { data: { cid: CID, value: { $type: "sh.unset.actor.page", visibility: "public" } } };
            },
            putRecord: async (params: unknown) => {
              calls.push(["put", params]);
              return { data: {} };
            },
          },
        },
      },
    };
    const pdsCall: PdsCall = async (_ctx, _did, op) => ({ kind: "ok", value: await op(agent as never) });
    const store = createPageStore(pdsCall);
    expect(await store.load(DID)).toEqual({ ok: true, value: { $type: "sh.unset.actor.page", visibility: "public" } });
    const record = {
      $type: "sh.unset.actor.page",
      visibility: "owner-only",
      createdAt: "2026-11-25T15:00:00.000Z",
    } as const;
    expect(await store.save(DID, () => ({ ok: true, record }))).toEqual({ ok: true });
    const at = { repo: DID, collection: "sh.unset.actor.page", rkey: "self" };
    expect(calls).toEqual([
      ["get", at],
      ["get", at],
      ["put", { ...at, record, swapRecord: CID }],
    ]);
  });
});
