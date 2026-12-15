import { describe, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import { internalApi } from "../../server/http/internal-api.ts";
import { testDeps } from "../../server/http/test-deps/index.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
const RKEY = "3jzfcijpj2z2a";

function world() {
  const events: string[] = [];
  const controls = { withdrawal: true, publication: true, allowed: true };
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
          events.push("canonical");
          return { ok: true, visibility };
        },
      },
      cards: { loadPage: async () => ({ ok: true, value: null }) },
      privateCards: { loadPage: async () => ({ ok: true, value: null }) },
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
  test("withdraws old copies before changing the canonical page, all inside the owner lock", async () => {
    const w = world();
    expect((await w.privacy()).status).toBe(200);
    expect(w.events).toEqual(["lock", "withdraw", "canonical", "publish", "unlock"]);
  });

  test("an incomplete withdrawal returns 503 without changing canonical data", async () => {
    const w = world();
    w.controls.withdrawal = false;
    const response = await w.privacy();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "pds_unreachable" });
    expect(w.events).toEqual(["lock", "withdraw", "unlock"]);
  });

  test("failed publication is reported and a later retry repopulates the audience copies", async () => {
    const w = world();
    w.controls.publication = false;
    expect((await w.privacy()).status).toBe(503);
    expect(w.events).toEqual(["lock", "withdraw", "canonical", "publish", "unlock"]);
    w.controls.publication = true;
    w.events.length = 0;
    expect((await w.privacy()).status).toBe(200);
    expect(w.events).toEqual(["lock", "withdraw", "canonical", "publish", "unlock"]);
  });

  test("a denied mutation never enters the lock or touches audience data", async () => {
    const w = world();
    w.controls.allowed = false;
    expect((await w.privacy()).status).toBe(403);
    expect(w.events).toEqual([]);
  });

  test.each([
    ["/me/page/documents", "PATCH", { documents: [{ rkey: RKEY, cid: CID, delete: true }] }],
    ["/me/page/documents", "PATCH", { documents: [{ rkey: RKEY, cid: CID, text: "Replacement" }] }],
    [`/me/page/cards/${RKEY}/visibility`, "PUT", { cid: CID, visibility: "only-me" }],
    [`/me/pictures/${CID}`, "DELETE", undefined],
  ])("%s %s also refuses destructive edits until withdrawal succeeds", async (path, method, body) => {
    const w = world();
    w.controls.withdrawal = false;
    expect((await w.request(path, body, method)).status).toBe(503);
    expect(w.events).toEqual(["lock", "withdraw", "unlock"]);
  });
});
