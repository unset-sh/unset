// A member's main page as the page job reads it when their grant does not.
import { describe, expect, test } from "bun:test";
import { type Did, IdentityError } from "../../../shared/identity/index.ts";
import type { PdsResult } from "./pds-call.ts";
import { createCardRepo } from "./card-repo.ts";
import { readWithoutGrant } from "./page-store.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";

const PDS = new URL("https://pds.test");
const PAGE = { $type: "sh.unset.actor.page", visibility: "owner-only" };

/** The page as the page job reads it, with `grant` what a call on the member's grant comes to. */
const read = (grant: PdsResult<never>, answer: () => Response, pdsOf: () => Promise<URL> = async () => PDS) => {
  const asked: string[] = [];
  const fetch = async (input: Parameters<typeof globalThis.fetch>[0]) => {
    asked.push(new URL(input instanceof Request ? input.url : String(input)).host);
    return answer();
  };
  const store = readWithoutGrant(
    createCardRepo(async () => grant),
    { fetch, pdsOf },
  );
  return store.loadPage(DID).then((loaded) => ({ loaded, asked }));
};
const ENDED = { kind: "auth_dead" } as PdsResult<never>;
const held = () => Response.json({ uri: `at://${DID}/sh.unset.actor.page/self`, cid: CID, value: PAGE });

describe("a member's page their grant does not reach", () => {
  test("is read from their public repo once it has ended, with nothing there as no page", async () => {
    expect((await read(ENDED, held)).loaded).toEqual({ ok: true, value: PAGE, cid: CID });
    const none = () => Response.json({ error: "RecordNotFound" }, { status: 400 });
    expect((await read(ENDED, none)).loaded).toEqual({ ok: true, value: null });
  });

  test("is unread while the PDS or the DID document does not answer", async () => {
    const unread = { ok: false, failure: "session_ended" } as const;
    expect((await read(ENDED, () => new Response(null, { status: 502 }))).loaded).toEqual(unread);
    const deactivated = () => Response.json({ error: "RepoDeactivated" }, { status: 400 });
    expect((await read(ENDED, deactivated)).loaded).toEqual(unread);
    const unusable = () => Promise.reject(new IdentityError("invalid_doc"));
    expect((await read(ENDED, held, unusable)).loaded).toEqual(unread);
    expect((await read(ENDED, held, () => Promise.reject(new Error("down")))).loaded).toEqual(unread);
  });

  test.each([
    ["does not cover the call", { kind: "scope_missing" }, "scope_missing"],
    ["cannot be renewed for now", { kind: "transient", code: "pds_unavailable" }, "pds_unreachable"],
    ["is refused by the PDS", { kind: "rejected", xrpcError: "InvalidRequest", status: 400 }, "failed"],
  ] as const)(
    "is read from their public repo when it %s, and unread only when that fails as well",
    async (_why, grant, failure) => {
      expect(await read(grant, held)).toEqual({ loaded: { ok: true, value: PAGE, cid: CID }, asked: [PDS.host] });
      const down = await read(grant, () => new Response(null, { status: 502 }));
      expect(down.loaded).toEqual({ ok: false, failure });
    },
  );

  test("is not looked for there once the grant has read it", async () => {
    const once = await read({ kind: "ok", value: { cid: CID, value: PAGE } as never }, held);
    expect(once).toEqual({ loaded: { ok: true, value: PAGE, cid: CID }, asked: [] });
  });
});
