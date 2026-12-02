// The chat routes through the internal API: who may ask, what each refusal looks like, and that chat being down never
// fails the count.
import { describe, expect, test } from "bun:test";
import { signEnvelope, verifyEnvelope } from "@unset-sh/chat-envelope";
import type { ChatAccount, ChatAccountStore, Localpart } from "../../domains/chat/account.ts";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import { internalApi } from "../../server/internal-api.ts";
import { testDeps } from "../../server/test-deps.ts";
import { createChat } from "./service.ts";

const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const STATE = "S".repeat(43);
const SESSION_ID = "00000000-0000-4000-8000-000000000001";
const LOCAL = "e".repeat(24) as Localpart;
const signedIn = { current: async () => ({ did: ME, expiresAt: new Date() }) };

const memoryStore = (rows: Map<string, ChatAccount>): ChatAccountStore => ({
  find: async (did) => rows.get(did) ?? null,
  draw: async (did, localpart) => {
    if (!rows.has(did)) rows.set(did, { localpart, state: "pending" });
    return rows.get(did) as ChatAccount;
  },
  markReady: async (did) => {
    const row = rows.get(did);
    if (row?.state === "pending") rows.set(did, { ...row, state: "ready" });
  },
  readyLocalpart: async (did) => (rows.get(did)?.state === "ready" ? (rows.get(did)?.localpart ?? null) : null),
  readyOwner: async (localpart) =>
    ([...rows].find(([, row]) => row.localpart === localpart && row.state === "ready")?.[0] as Did | undefined) ?? null,
});

const ticketRequest = (state = STATE) =>
  new Request("http://backend/me/chat/tickets", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ state }),
  });

describe("POST /me/chat/tickets", () => {
  test("signs a ticket the door's public key verifies, creating the account first", async () => {
    const { privateKey, publicKey } = (await crypto.subtle.generateKey("Ed25519", true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const rows = new Map<string, ChatAccount>();
    const chat = createChat({
      viewerOf: async () => ({ did: ME, sessionId: SESSION_ID }),
      stepUp: async () => "fresh",
      accounts: memoryStore(rows),
      ticketing: { create: async () => true, sign: (body) => signEnvelope(privateKey, "api", body) },
      count: async () => null,
    });
    const response = await internalApi(testDeps({ sessions: signedIn, chat })).handle(ticketRequest());
    expect(response.status).toBe(201);
    const { ticket } = (await response.json()) as { ticket: string };
    const now = new Date();
    const body = await verifyEnvelope(new Map([["api", publicKey]]), ticket, "chat-door", now);
    expect(body).toMatchObject({ did: ME, state: STATE, localpart: rows.get(ME)?.localpart });
    expect(rows.get(ME)?.state).toBe("ready");
    expect(body.exp - Math.floor(now.getTime() / 1000)).toBeGreaterThanOrEqual(59);
    expect(body.exp - Math.floor(now.getTime() / 1000)).toBeLessThanOrEqual(60);
    expect(String(body.sessionRef)).not.toContain(SESSION_ID);
  });

  test("no session is 401, before anything else", async () => {
    const app = internalApi(testDeps({ sessions: { current: async () => null } }));
    const response = await app.handle(ticketRequest());
    expect(response.status).toBe(401);
    expect(((await response.json()) as { code: string }).code).toBe("no_session");
  });

  test("a state that is not the door's one-time value is refused", async () => {
    const app = internalApi(testDeps({ sessions: signedIn }));
    expect((await app.handle(ticketRequest("short"))).status).toBe(422);
  });

  test("chat-admin down is 503 chat_unavailable, with no detail", async () => {
    const chat = createChat({
      viewerOf: async () => ({ did: ME, sessionId: SESSION_ID }),
      stepUp: async () => "fresh",
      accounts: memoryStore(new Map()),
      ticketing: { create: async () => false, sign: async () => expect.unreachable() },
      count: async () => null,
    });
    const response = await internalApi(testDeps({ sessions: signedIn, chat })).handle(ticketRequest());
    expect(response.status).toBe(503);
    expect(response.headers.get("content-type")).toBe("application/problem+json");
    expect(await response.json()).toEqual({
      type: "about:blank",
      title: "Service Unavailable",
      status: 503,
      code: "chat_unavailable",
    });
  });

  test("chat not configured is chat_unavailable, and a locked account chat_closed", async () => {
    const unconfigured = createChat({
      viewerOf: async () => ({ did: ME, sessionId: SESSION_ID }),
      stepUp: async () => "fresh",
      accounts: memoryStore(new Map()),
      count: async () => null,
    });
    const off = await internalApi(testDeps({ sessions: signedIn, chat: unconfigured })).handle(ticketRequest());
    expect(off.status).toBe(503);
    const locked = createChat({
      viewerOf: async () => ({ did: ME, sessionId: SESSION_ID }),
      stepUp: async () => "fresh",
      accounts: memoryStore(new Map([[ME, { localpart: LOCAL, state: "locked" }]])),
      ticketing: { create: async () => expect.unreachable(), sign: async () => expect.unreachable() },
      count: async () => null,
    });
    const closed = await internalApi(testDeps({ sessions: signedIn, chat: locked })).handle(ticketRequest());
    expect(closed.status).toBe(403);
    expect(((await closed.json()) as { code: string }).code).toBe("chat_closed");
  });

  test("no passkey is passkey_missing and no fresh assertion passkey_required, before an account is made", async () => {
    for (const stepUp of ["passkey_missing", "passkey_required"] as const) {
      const rows = new Map<string, ChatAccount>();
      const chat = createChat({
        viewerOf: async () => ({ did: ME, sessionId: SESSION_ID }),
        stepUp: async () => stepUp,
        accounts: memoryStore(rows),
        ticketing: { create: async () => expect.unreachable(), sign: async () => expect.unreachable() },
        count: async () => null,
      });
      const response = await internalApi(testDeps({ sessions: signedIn, chat })).handle(ticketRequest());
      expect([response.status, await response.json()]).toEqual([
        403,
        { type: "about:blank", title: "Forbidden", status: 403, code: stepUp },
      ]);
      expect(rows.size).toBe(0);
    }
  });

  test("the auth store down while checking the step-up is a 500 problem, and no ticket", async () => {
    const chat = createChat({
      viewerOf: async () => ({ did: ME, sessionId: SESSION_ID }),
      stepUp: async () => {
        throw new Error("db down");
      },
      accounts: memoryStore(new Map()),
      ticketing: { create: async () => expect.unreachable(), sign: async () => expect.unreachable() },
      count: async () => null,
    });
    const response = await internalApi(testDeps({ sessions: signedIn, chat })).handle(ticketRequest());
    expect([response.status, ((await response.json()) as { code: string }).code]).toEqual([500, "failed"]);
  });
});

describe("GET /users/:actor/chat-contact", () => {
  const lookup = (may: "allow" | "deny" | "unavailable", localpart: Localpart | null, did = OTHER) => {
    const asked: string[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: {
          may: async (_principal, action, resource) => {
            asked.push(`${action} ${resource.kind} ${resource.id}`);
            return may;
          },
        },
        chat: { contact: async () => localpart },
      }),
    );
    return { asked, response: app.handle(new Request(`http://backend/users/${did}/chat-contact`)) };
  };

  test("answers the localpart when the caller may read the profile", async () => {
    const { asked, response } = lookup("allow", LOCAL);
    expect(await (await response).json()).toEqual({ localpart: LOCAL });
    expect(asked).toEqual([`read profile ${OTHER}`]);
  });

  test("a profile the caller may not read, a DID that is no member and a member without chat answer the same bytes", async () => {
    const answers = await Promise.all(
      [lookup("deny", LOCAL), lookup("allow", null), lookup("deny", null, "not-a-did")].map(async ({ response }) => {
        const answer = await response;
        return { status: answer.status, type: answer.headers.get("content-type"), body: await answer.text() };
      }),
    );
    expect(answers[0]).toEqual({
      status: 404,
      type: "application/problem+json",
      body: '{"type":"about:blank","title":"Not Found","status":404,"code":"not_found"}',
    });
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
  });

  test("no decision is 503, and no session 401", async () => {
    expect((await lookup("unavailable", LOCAL).response).status).toBe(503);
    const app = internalApi(testDeps({ sessions: { current: async () => null } }));
    expect((await app.handle(new Request(`http://backend/users/${OTHER}/chat-contact`))).status).toBe(401);
  });
});

describe("GET /me/chat/count", () => {
  test("answers the door's number, or null, for the caller", async () => {
    for (const unread of [4, null]) {
      const asked: string[] = [];
      const app = internalApi(
        testDeps({ sessions: signedIn, chat: { count: async (did) => (asked.push(did), unread) } }),
      );
      const response = await app.handle(new Request("http://backend/me/chat/count"));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ unread });
      expect(asked).toEqual([ME]);
    }
  });
});
