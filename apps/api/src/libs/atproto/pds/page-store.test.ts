// The main page's store: the member's sh.unset.actor.page record under "self", over a stand-in agent.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../../domains/identity/index.ts";
import type { PdsResult } from "./pds-call.ts";
import { createPageStore, readWithoutGrant } from "./page-store.ts";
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

const PDS = new URL("https://pds.test");
const PAGE = { $type: "sh.unset.actor.page", visibility: "owner-only" };

/** The page as the graph worker reads it, with `grant` what a call on the member's grant comes to. */
const read = (grant: PdsResult<never>, answer: () => Response, pdsOf: () => Promise<URL | null> = async () => PDS) => {
  const asked: string[] = [];
  const fetch = async (input: Parameters<typeof globalThis.fetch>[0]) => {
    asked.push(new URL(input instanceof Request ? input.url : String(input)).host);
    return answer();
  };
  const store = readWithoutGrant(
    createPageStore(async () => grant),
    { fetch, pdsOf },
  );
  return store.load(DID).then((loaded) => ({ loaded, asked }));
};
const ENDED = { kind: "auth_dead" } as PdsResult<never>;
const held = () => Response.json({ uri: `at://${DID}/sh.unset.actor.page/self`, cid: CID, value: PAGE });

describe("a member's page once their grant has ended", () => {
  test("is read from their public repo, with nothing there as no page", async () => {
    expect((await read(ENDED, held)).loaded).toEqual({ ok: true, value: PAGE });
    const none = () => Response.json({ error: "RecordNotFound" }, { status: 400 });
    expect((await read(ENDED, none)).loaded).toEqual({ ok: true, value: null });
  });

  test("is unread while the PDS or the DID document does not answer", async () => {
    const unread = { ok: false, failure: "session_ended" } as const;
    expect((await read(ENDED, () => new Response(null, { status: 502 }))).loaded).toEqual(unread);
    const deactivated = () => Response.json({ error: "RepoDeactivated" }, { status: 400 });
    expect((await read(ENDED, deactivated)).loaded).toEqual(unread);
    expect((await read(ENDED, held, async () => null)).loaded).toEqual(unread);
    expect((await read(ENDED, held, () => Promise.reject(new Error("down")))).loaded).toEqual(unread);
  });

  test("is not looked for there while the grant is held", async () => {
    const down = await read({ kind: "transient" } as PdsResult<never>, held);
    expect(down).toEqual({ loaded: { ok: false, failure: "pds_unreachable" }, asked: [] });
  });
});
