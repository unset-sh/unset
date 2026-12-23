// Both of a member's stores read together, over the real call to their server and a stand-in for that server.
import { expect, test } from "bun:test";
import { readOwnedStores } from "../../../shared/documents/owned-stores.ts";
import type { Did } from "../../../shared/identity/index.ts";
import { createCardRepo } from "./card-repo.ts";
import { createPdsCall } from "./pds-call.ts";
import { createSpaceCardRepo } from "./space-repo.ts";
import { sessionOver } from "./test-session.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const CARD = {
  uri: `at://${DID}/sh.unset.card/3jzfcijpj2z2a`,
  cid: "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi",
};

test("a listing cut off by the limit asks for no further page, and nothing else is asked either", async () => {
  const asked: string[] = [];
  const session = sessionOver(async (at) => {
    asked.push(at.pathname.replace("/xrpc/com.atproto.", ""));
    await Bun.sleep(30);
    switch (at.pathname) {
      case "/xrpc/com.atproto.space.listSpaces":
        return Response.json({ spaces: [] });
      case "/xrpc/com.atproto.repo.getRecord":
        return Response.json({ ...CARD, value: { $type: "sh.unset.actor.page", cards: [] } });
      case "/xrpc/com.atproto.repo.listRecords":
        // There is always another page.
        return Response.json({
          cursor: String(asked.length),
          records: [{ ...CARD, value: { $type: "sh.unset.card" } }],
        });
      default:
        return Response.json({ error: "MethodNotImplemented" }, { status: 501 });
    }
  });
  const { pdsCall } = createPdsCall({
    client: { restore: async () => ({ ...session }) },
    attempt: (use) => use(),
    forgetGrant: () => Promise.resolve(),
    tokenSetRemains: async () => true,
    log: { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} },
  });
  const stores = { public: createCardRepo(pdsCall), private: createSpaceCardRepo(pdsCall) };
  expect(await readOwnedStores(stores, DID, async () => undefined, 200)).toBe("late");
  const before = asked.length;
  expect(asked.filter((each) => each === "repo.listRecords").length).toBeGreaterThan(2);
  await Bun.sleep(200);
  expect(asked.length).toBe(before);
});
