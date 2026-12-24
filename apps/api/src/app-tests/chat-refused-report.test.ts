// What chat's door is told when the moderation service refuses a report: the same as before the member's own report
// route told a refusal apart (app.ts hands chat its report port).
import { expect, test } from "bun:test";
import { signEnvelope } from "@unset-sh/chat-envelope";
import { createDoorAskReader } from "../libs/chat-server/index.ts";
import type { Localpart } from "../domains/chat/account.ts";
import type { Did } from "../shared/identity/index.ts";
import type { StoreFailure } from "../shared/store-failure.ts";
import { sessionRef } from "../domains/chat/ticket.ts";
import { createChat } from "../modules/chat/service.ts";
import { internalApi } from "../app.ts";
import { testDeps } from "./test-deps/index.ts";

const VIEWER = "did:plc:cccccccccccccccccccccccc";
const PARTNER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const LOCAL = "e".repeat(24) as Localpart;
const SESSION = "11111111-1111-4111-8111-111111111111";

/** The door's answer to a report whose port fails with `failure`. */
async function reportedFromChat(failure: StoreFailure) {
  const door = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
  const chat = createChat({
    viewerOf: async () => null,
    stepUp: async () => "no_session",
    accounts: {
      find: async () => null,
      draw: async () => expect.unreachable(),
      markReady: async () => expect.unreachable(),
      close: async () => expect.unreachable(),
      reopen: async () => expect.unreachable(),
      readyLocalpart: async () => null,
      readyOwner: async (localpart) => (localpart === LOCAL ? PARTNER : null),
    },
    count: async () => null,
    doorAsk: {
      read: createDoorAskReader({ keys: new Map([["door", door.publicKey]]), burn: async () => true }),
      liveSessions: async () => [{ id: SESSION, createdAt: new Date("2026-12-03T09:00:00.000Z") }],
    },
  });
  const envelope = await signEnvelope(door.privateKey, "door", {
    aud: "api",
    jti: crypto.randomUUID().replaceAll("-", ""),
    exp: Math.floor(Date.now() / 1000) + 30,
    cmd: "report",
    viewer: VIEWER,
    sessionRef: await sessionRef(SESSION),
    localpart: LOCAL,
  });
  const response = await internalApi(testDeps({ chat, report: async () => ({ ok: false, failure }) })).handle(
    new Request("http://backend/chat-door/reports", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ envelope, reason: "spam", message: { mine: false, at: 0, text: "words" }, earlier: [] }),
    }),
  );
  return { status: response.status, body: await response.json() };
}

test("a refused report from chat is answered as one that could not be sent, as before", async () => {
  const unsent = await reportedFromChat("pds_unreachable");
  expect(unsent).toMatchObject({ status: 503, body: { code: "pds_unreachable" } });
  expect(await reportedFromChat("failed")).toEqual(unsent);
});

test("another failure of a report from chat keeps its own answer", async () => {
  expect(await reportedFromChat("session_ended")).toMatchObject({ body: { code: "session_ended" } });
});
