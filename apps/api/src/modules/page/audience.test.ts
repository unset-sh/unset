import { describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { internalApi } from "../../app.ts";
import { testDeps } from "../../app-tests/test-deps/index.ts";
import { storeOf } from "../../app-tests/test-deps/pages.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
const RKEY = "3jzfcijpj2z2a";

function world(closedCards?: ReturnType<typeof storeOf>) {
  const events: string[] = [];
  const controls = { withdrawal: true, publication: true, allowed: true, leaves: false, leavesOnceOpen: false };
  const app = internalApi(
    testDeps({
      sessions: { current: async () => ({ did: DID, expiresAt: new Date("2099-01-01T00:00:00Z") }) },
      authorizer: { may: async () => (controls.allowed ? "allow" : "deny") },
      audiences: {
        run: async (did, operation) => {
          expect(did).toBe(DID);
          events.push("lock");
          try {
            return await operation();
          } finally {
            events.push("unlock");
          }
        },
        choose: async (_did, _visibility, change) => {
          events.push("lock");
          if (controls.leaves) controls.allowed = false;
          const value = await change();
          events.push("unlock");
          return { kind: "done", value };
        },
        expect: async () => true,
        picturesLeft: async () => ({}),
        lastTry: async () => ({ unfit: [], unread: [] }),
        held: () => true,
        withdraw: async () => {
          events.push("withdraw");
          return controls.withdrawal;
        },
        publish: async () => {
          events.push("publish");
          return controls.publication;
        },
      },
      pages: {
        set: async (_did, visibility) => {
          if (visibility === "public" && !controls.allowed) return { ok: false, reason: "inactive" };
          events.push("canonical");
          if (controls.leavesOnceOpen) controls.allowed = false;
          return { ok: true, visibility };
        },
      },
      pageChanges: { enqueue: async () => undefined },
      narrowings: {
        ...testDeps().narrowings,
        begin: async (_did, ask) => {
          events.push("hold");
          return { ...ask, version: "1", state: "moving", rev: null };
        },
      },
      cards: {
        listRecords: async () => ({ ok: true, records: [] }),
        loadPage: async () => ({
          ok: true,
          value: closedCards === undefined ? null : { visibility: "public", cards: [] },
        }),
      },
      privateCards: closedCards ?? { loadPage: async () => ({ ok: true, value: null }) },
    }),
  );
  const request = (path: string, body: unknown, method = "PATCH") =>
    app.handle(
      new Request(`http://backend${path}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  return { events, controls, request, privacy: () => request("/me/page", { visibility: "friends" }) };
}

describe("audience publication around page mutations", () => {
  test("a denied mutation never enters the lock or touches audience data", async () => {
    const w = world();
    w.controls.allowed = false;
    expect((await w.privacy()).status).toBe(403);
    expect(w.events).toEqual([]);
  });

  test("someone whose account became inactive during the wait for the lock may still close the page, and not open it", async () => {
    const w = world();
    w.controls.leaves = true;
    const opened = await w.request("/me/page", { visibility: "public" });
    expect([opened.status, await opened.json()]).toMatchObject([403, { code: "forbidden" }]);
    expect(w.events).toEqual(["lock", "unlock"]);
    w.controls.allowed = true;
    expect((await w.privacy()).status).toBe(200);
    expect(w.events).toEqual(["lock", "unlock", "lock", "canonical", "publish", "unlock"]);
  });

  test("a card that goes with the page stays closed when the account became inactive once the page was open", async () => {
    const w = world(storeOf(DID, { [RKEY]: "Hello" }));
    w.controls.leavesOnceOpen = true;
    const answer = await w.request("/me/page", { visibility: "public" });
    expect([answer.status, await answer.json()]).toEqual([200, { visibility: "public", unmoved: 1 }]);
  });

  test.each([
    // The deleted card is hidden from everyone else before anything can fail.
    ["/me/page/documents", "PATCH", { documents: [{ rkey: RKEY, cid: CID, delete: true }] }, ["hold"], 200],
    [
      "/me/page/documents",
      "PATCH",
      { documents: [{ rkey: RKEY, cid: CID, audience: "public", text: "Replacement" }] },
      [],
      503,
    ],
    [`/me/pictures/${CID}?records=${RKEY}`, "DELETE", undefined, ["hold"], 202],
  ])("%s %s also refuses destructive edits until withdrawal succeeds", async (path, method, body, first, status) => {
    const w = world();
    w.controls.withdrawal = false;
    const answer = await w.request(path, body, method);
    expect(answer.status).toBe(status);
    // The deletion is on record, so the caller is told that it is tried again.
    if (status === 200)
      expect(await answer.json()).toMatchObject({
        deleted: [],
        undeleted: [{ again: true }],
        stopped: "pds_unreachable",
      });
    if (status === 202) expect(await answer.json()).toEqual({ again: true, reason: "pds_unreachable" });
    expect(w.events).toEqual(["lock", ...first, "withdraw", "unlock"]);
  });
});
