// The door's lookups through the internal API (modules/chat, adapters/chat-admin createDoorAskReader): a signed,
// single-use envelope from the door's key, naming a viewer and the reference of one of their live unset.sh sessions,
// gets what that viewer would get from GET /users/:actor/chat-contact, the same 404 bytes included, and anything else
// is door_refused.
import { describe, expect, test } from "bun:test";
import { signEnvelope } from "@unset-sh/chat-envelope";
import { createDoorAskReader } from "../adapters/chat-admin/index.ts";
import type { ChatAccount, ChatAccountStore, Localpart } from "../domains/chat/account.ts";
import type { Did } from "../domains/identity/index.ts";
import { sessionRef } from "../domains/chat/ticket.ts";
import { createChat } from "../modules/chat/service.ts";
import { internalApi } from "./internal-api.ts";
import { testDeps } from "./test-deps.ts";

const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const LOCAL = "e".repeat(24) as Localpart;
/** The viewer's one live unset.sh session; the door holds its reference from the ticket. */
const VIEWER_SESSION = "11111111-1111-4111-8111-111111111111";
const REF = await sessionRef(VIEWER_SESSION);

const memoryStore = (rows: Map<string, ChatAccount>): ChatAccountStore => ({
  find: async (did) => rows.get(did) ?? null,
  draw: async () => expect.unreachable(),
  markReady: async () => expect.unreachable(),
  readyLocalpart: async (did) => (rows.get(did)?.state === "ready" ? (rows.get(did)?.localpart ?? null) : null),
  readyOwner: async (localpart) =>
    ([...rows].find(([, row]) => row.localpart === localpart && row.state === "ready")?.[0] as Did | undefined) ?? null,
});

describe("the door's lookups, POST /chat-door/contacts and /chat-door/names", () => {
  const VIEWER = "did:plc:cccccccccccccccccccccccc";
  const setup = async (may: "allow" | "deny" = "allow") => {
    const door = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
    const stranger = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
    const burnt = new Set<string>();
    const asked: string[] = [];
    const chat = createChat({
      viewerOf: async () => null,
      stepUp: async () => "no_session",
      accounts: memoryStore(new Map([[OTHER, { localpart: LOCAL, state: "ready" }]])),
      count: async () => null,
      doorAsk: {
        read: createDoorAskReader({
          keys: new Map([["door", door.publicKey]]),
          burn: async (jti) => !burnt.has(jti) && Boolean(burnt.add(jti)),
        }),
        liveSessions: async (did) => (did === VIEWER ? [VIEWER_SESSION] : []),
      },
      name: async (did) => (did === OTHER ? "Other Member" : null),
    });
    const app = internalApi(
      testDeps({
        sessions: { current: async () => null },
        authorizer: {
          may: async (principal, action, resource) => {
            asked.push(`${principal.kind === "member" ? principal.did : "anonymous"} ${action} ${resource.id}`);
            return may;
          },
        },
        chat,
      }),
    );
    const envelope = (fields: Record<string, string>, key = door.privateKey, kid = "door") =>
      signEnvelope(key, kid, {
        aud: "api",
        jti: crypto.randomUUID().replaceAll("-", ""),
        exp: Math.floor(Date.now() / 1000) + 30,
        ...fields,
      });
    const post = async (path: string, token: string) => {
      const response = await app.handle(
        new Request(`http://backend/chat-door/${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ envelope: token }),
        }),
      );
      return { status: response.status, body: await response.text() };
    };
    return { asked, envelope, post, stranger };
  };

  test("a contact is answered for the viewer the envelope names, once", async () => {
    const { asked, envelope, post } = await setup();
    const token = await envelope({ cmd: "contact", viewer: VIEWER, sessionRef: REF, did: OTHER });
    expect(await post("contacts", token)).toEqual({ status: 200, body: JSON.stringify({ localpart: LOCAL }) });
    expect(asked).toEqual([`${VIEWER} read ${OTHER}`]);
    expect((await post("contacts", token)).status).toBe(401);
  });

  test("a viewer the door names without one of their live sessions is door_refused, and nothing is read", async () => {
    const { asked, envelope, post } = await setup();
    for (const [path, token] of [
      // Another member who never signed in through the door, with the reference the door holds for VIEWER.
      ["contacts", await envelope({ cmd: "contact", viewer: OTHER, sessionRef: REF, did: OTHER })],
      ["names", await envelope({ cmd: "name", viewer: OTHER, sessionRef: REF, localpart: LOCAL })],
      // VIEWER with a forged reference, or the reference of a session that has ended.
      ["contacts", await envelope({ cmd: "contact", viewer: VIEWER, sessionRef: "f".repeat(43), did: OTHER })],
      [
        "contacts",
        await envelope({ cmd: "contact", viewer: VIEWER, sessionRef: await sessionRef("ended"), did: OTHER }),
      ],
      // No reference at all, as the door sent before.
      ["contacts", await envelope({ cmd: "contact", viewer: VIEWER, did: OTHER })],
    ] as const) {
      const answer = await post(path, token);
      expect(answer.status).toBe(401);
      expect(JSON.parse(answer.body).code).toBe("door_refused");
    }
    expect(asked).toEqual([]);
  });

  test("a viewer who may not read the profile gets the same 404 bytes as the session route", async () => {
    const { envelope, post } = await setup("deny");
    const denied = await post(
      "contacts",
      await envelope({ cmd: "contact", viewer: VIEWER, sessionRef: REF, did: OTHER }),
    );
    expect(denied).toEqual({
      status: 404,
      body: '{"type":"about:blank","title":"Not Found","status":404,"code":"not_found"}',
    });
  });

  test("another signer, another command, an extra field or a wrong audience is door_refused", async () => {
    const { envelope, post, stranger } = await setup();
    for (const token of [
      await envelope({ cmd: "contact", viewer: VIEWER, sessionRef: REF, did: OTHER }, stranger.privateKey),
      await envelope({ cmd: "name", viewer: VIEWER, sessionRef: REF, did: OTHER }),
      await envelope({ cmd: "contact", viewer: VIEWER, sessionRef: REF, did: OTHER, localpart: LOCAL }),
      await envelope({ cmd: "contact", viewer: VIEWER, sessionRef: REF, did: OTHER, aud: "chat-admin" }),
    ]) {
      const answer = await post("contacts", token);
      expect(answer.status).toBe(401);
      expect(JSON.parse(answer.body).code).toBe("door_refused");
    }
  });

  test("a partner's public name by localpart; an unknown localpart is not_found", async () => {
    const { asked, envelope, post } = await setup();
    const found = await post(
      "names",
      await envelope({ cmd: "name", viewer: VIEWER, sessionRef: REF, localpart: LOCAL }),
    );
    expect(found).toEqual({ status: 200, body: JSON.stringify({ name: "Other Member" }) });
    expect(asked).toEqual([`${VIEWER} read ${OTHER}`]);
    const unknown = await post(
      "names",
      await envelope({ cmd: "name", viewer: VIEWER, sessionRef: REF, localpart: "f".repeat(24) }),
    );
    expect(unknown.status).toBe(404);
  });

  test("chat not configured is chat_unavailable", async () => {
    const app = internalApi(
      testDeps({
        chat: createChat({
          viewerOf: async () => null,
          stepUp: async () => "no_session",
          accounts: memoryStore(new Map()),
          count: async () => null,
        }),
      }),
    );
    const response = await app.handle(
      new Request("http://backend/chat-door/contacts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ envelope: "a.b" }),
      }),
    );
    expect(response.status).toBe(503);
  });
});
