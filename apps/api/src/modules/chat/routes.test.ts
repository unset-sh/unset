// The chat routes through the internal API: who may ask, what each refusal looks like, and that chat being down never
// fails the count.
import { describe, expect, test } from "bun:test";
import { signEnvelope, verifyEnvelope } from "@unset-sh/chat-envelope";
import type { ChatAccount, ChatAccountStore, Localpart } from "../../domains/chat/account.ts";
import type { MediaDeletion } from "../../domains/chat/media.ts";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import { internalApi } from "../../server/http/internal-api.ts";
import { testDeps } from "../../server/http/test-deps/index.ts";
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
  close: async () => expect.unreachable(),
  reopen: async () => expect.unreachable(),
  readyLocalpart: async (did) => (rows.get(did)?.state === "ready" ? (rows.get(did)?.localpart ?? null) : null),
  readyOwner: async (localpart) =>
    ([...rows].find(([, row]) => row.localpart === localpart && row.state === "ready")?.[0] as Did | undefined) ?? null,
});

const ticketRequest = (state = STATE, stepUp?: boolean, reset?: true) =>
  new Request("http://backend/me/chat/tickets", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ state, ...(stepUp === undefined ? {} : { stepUp }), ...(reset ? { reset } : {}) }),
  });

describe("POST /me/chat/tickets", () => {
  test("signs a ticket the door's public key verifies, drawing the account first", async () => {
    const { privateKey, publicKey } = (await crypto.subtle.generateKey("Ed25519", true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const rows = new Map<string, ChatAccount>();
    const chat = createChat({
      viewerOf: async () => ({ did: ME, sessionId: SESSION_ID }),
      stepUp: async () => "fresh",
      accounts: memoryStore(rows),
      sign: (body) => signEnvelope(privateKey, "api", body),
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

  test("each ticket syncs the member's blocks to chat, and a sync that fails never fails the ticket", async () => {
    const synced: Did[] = [];
    const chat = createChat({
      viewerOf: async () => ({ did: ME, sessionId: SESSION_ID }),
      stepUp: async () => "fresh",
      accounts: memoryStore(new Map()),
      sign: async () => "ticket",
      count: async () => null,
      syncBlocks: async (did) => {
        synced.push(did);
        throw new Error("homeserver down");
      },
    });
    const app = internalApi(testDeps({ sessions: signedIn, chat }));
    expect((await app.handle(ticketRequest())).status).toBe(201);
    expect((await app.handle(ticketRequest())).status).toBe(201);
    expect(synced).toEqual([ME, ME]);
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

  test("chat not configured is chat_unavailable, and a locked account chat_closed", async () => {
    const unconfigured = createChat({
      viewerOf: async () => ({ did: ME, sessionId: SESSION_ID }),
      stepUp: async () => "fresh",
      accounts: memoryStore(new Map()),
      count: async () => null,
    });
    const off = await internalApi(testDeps({ sessions: signedIn, chat: unconfigured })).handle(ticketRequest());
    expect(off.status).toBe(503);
    expect(off.headers.get("content-type")).toBe("application/problem+json");
    expect(await off.json()).toEqual({
      type: "about:blank",
      title: "Service Unavailable",
      status: 503,
      code: "chat_unavailable",
    });
    const locked = createChat({
      viewerOf: async () => ({ did: ME, sessionId: SESSION_ID }),
      stepUp: async () => "fresh",
      accounts: memoryStore(new Map([[ME, { localpart: LOCAL, state: "locked" }]])),
      sign: async () => expect.unreachable(),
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
        sign: async () => expect.unreachable(),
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

  describe("the gate", () => {
    const gateOf = async (stepUp: "fresh" | "passkey_required" | "passkey_missing", flag: boolean, asked?: boolean) => {
      const { privateKey, publicKey } = (await crypto.subtle.generateKey("Ed25519", true, [
        "sign",
        "verify",
      ])) as CryptoKeyPair;
      const chat = createChat({
        viewerOf: async () => ({ did: ME, sessionId: SESSION_ID }),
        stepUp: async () => stepUp,
        accounts: memoryStore(new Map()),
        sign: (body) => signEnvelope(privateKey, "api", body),
        count: async () => null,
        doorPasskeys: { has: async (did) => flag && did === ME, set: async () => expect.unreachable() },
      });
      const response = await internalApi(testDeps({ sessions: signedIn, chat })).handle(ticketRequest(STATE, asked));
      const body = (await response.json()) as { ticket?: string; code?: string };
      if (body.ticket === undefined) return body.code;
      return (await verifyEnvelope(new Map([["api", publicKey]]), body.ticket, "chat-door", new Date())).gate;
    };

    test("a fresh unset.sh step-up gates a member without a chat passkey, or one who chose their recovery key", async () => {
      expect(await gateOf("fresh", false)).toBe("passkey");
      expect(await gateOf("fresh", true, true)).toBe("passkey");
    });

    test("a member with a chat passkey gets a ticket the door must gate, fresh step-up or not", async () => {
      expect(await gateOf("fresh", true)).toBe("door");
      expect(await gateOf("passkey_required", true)).toBe("door");
      expect(await gateOf("passkey_missing", true)).toBe("door");
    });

    test("a reset takes only an assertion made for this hop's state, once; a fresh step-up alone is not enough", async () => {
      const { privateKey, publicKey } = (await crypto.subtle.generateKey("Ed25519", true, [
        "sign",
        "verify",
      ])) as CryptoKeyPair;
      const bound = new Set([STATE]);
      const chat = createChat({
        viewerOf: async () => ({ did: ME, sessionId: SESSION_ID }),
        stepUp: async () => "fresh",
        takeChatReset: async (_headers, state) => bound.delete(state),
        accounts: memoryStore(new Map()),
        sign: (body) => signEnvelope(privateKey, "api", body),
        count: async () => null,
        doorPasskeys: { has: async () => true, set: async () => expect.unreachable() },
      });
      const app = internalApi(testDeps({ sessions: signedIn, chat }));
      const ask = async (state: string) => {
        const body = (await (await app.handle(ticketRequest(state, true, true))).json()) as {
          ticket?: string;
          code?: string;
        };
        if (body.ticket === undefined) return body.code;
        return (await verifyEnvelope(new Map([["api", publicKey]]), body.ticket, "chat-door", new Date())).gate;
      };
      expect(await ask("T".repeat(43))).toBe("passkey_required");
      expect(await ask(STATE)).toBe("reset");
      expect(await ask(STATE)).toBe("passkey_required");
      // Without the port, no reset ticket at all.
      const unbound = createChat({
        viewerOf: async () => ({ did: ME, sessionId: SESSION_ID }),
        stepUp: async () => "fresh",
        accounts: memoryStore(new Map()),
        sign: async () => expect.unreachable(),
        count: async () => null,
      });
      const refused = await internalApi(testDeps({ sessions: signedIn, chat: unbound })).handle(
        ticketRequest(STATE, true, true),
      );
      expect([refused.status, ((await refused.json()) as { code: string }).code]).toEqual([403, "passkey_required"]);
    });

    test("without a chat passkey, or when the member chose their recovery key, the step-up is required", async () => {
      expect(await gateOf("passkey_required", false)).toBe("passkey_required");
      expect(await gateOf("passkey_missing", false)).toBe("passkey_missing");
      expect(await gateOf("passkey_required", true, true)).toBe("passkey_required");
    });
  });

  test("the auth store down while checking the step-up is a 500 problem, and no ticket", async () => {
    const chat = createChat({
      viewerOf: async () => ({ did: ME, sessionId: SESSION_ID }),
      stepUp: async () => {
        throw new Error("db down");
      },
      accounts: memoryStore(new Map()),
      sign: async () => expect.unreachable(),
      count: async () => null,
    });
    const response = await internalApi(testDeps({ sessions: signedIn, chat })).handle(ticketRequest());
    expect([response.status, ((await response.json()) as { code: string }).code]).toEqual([500, "failed"]);
  });
});

describe("GET /users/:actor/chat-contact", () => {
  const lookup = (localpart: Localpart | null, did = OTHER) => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        // Neither page privacy nor a block plays a part: a blocked caller's request stays pending in chat.
        graph: { ...testDeps().graph, safety: async () => expect.unreachable() },
        chat: { contact: async () => localpart },
      }),
    );
    return app.handle(new Request(`http://backend/users/${did}/chat-contact`));
  };

  test("answers any member's localpart, whatever their page privacy or blocks", async () => {
    expect(await (await lookup(LOCAL)).json()).toEqual({ localpart: LOCAL });
  });

  test("a DID that is no member and a member without chat answer the same bytes", async () => {
    const answers = await Promise.all(
      [lookup(null), lookup(null, "not-a-did")].map(async (response) => {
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
  });

  test("no session is 401", async () => {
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

describe("GET /me/chat/setup", () => {
  const app = (setups?: Parameters<typeof createChat>[0]["setups"], sessions = signedIn) =>
    internalApi(
      testDeps({
        sessions,
        chat: createChat({
          viewerOf: async () => null,
          stepUp: async () => "no_session",
          accounts: memoryStore(new Map()),
          count: async () => null,
          ...(setups ? { setups } : {}),
        }),
      }),
    );
  const ask = async (target: ReturnType<typeof app>) => {
    const response = await target.handle(new Request("http://backend/me/chat/setup"));
    return { status: response.status, body: (await response.json()) as { state?: string; code?: string } };
  };

  test("a saved key is ready without a chat passkey; the door's own words otherwise", async () => {
    for (const [row, state] of [
      [null, "not_started"],
      ["not_started", "not_started"],
      ["key_saved", "ready"],
      ["needs_attention", "needs_attention"],
    ] as const) {
      const asked: string[] = [];
      const answer = await ask(
        app({ read: async (did) => (asked.push(did), row), report: () => expect.unreachable() }),
      );
      expect(answer).toEqual({ status: 200, body: { state } });
      expect(asked).toEqual([ME]);
    }
  });

  test("chat not configured is not_started, and no session 401 no_session", async () => {
    expect(await ask(app())).toEqual({ status: 200, body: { state: "not_started" } });
    const anonymous = await ask(app(undefined, { current: async () => null } as unknown as typeof signedIn));
    expect(anonymous.status).toBe(401);
    expect(anonymous.body.code).toBe("no_session");
  });
});

describe("the caller's chat passkeys, GET /me/chat/passkeys and DELETE /me/chat/passkeys/:id", () => {
  const MINE = "m".repeat(20);
  const LAST = "l".repeat(20);
  const THEIRS = "t".repeat(20);
  const world = (stepUp: "fresh" | "stale" | "no_session" = "fresh", configured = true) => {
    const kept = new Map([
      [MINE, LOCAL],
      [LAST, LOCAL],
      [THEIRS, "f".repeat(24)],
    ]);
    const flags = new Map<string, boolean>([[ME, true]]);
    const chat = createChat({
      viewerOf: async () => null,
      stepUp: async () => (stepUp === "stale" ? "passkey_required" : stepUp),
      accounts: memoryStore(new Map([[ME, { localpart: LOCAL, state: "ready" }]])),
      count: async () => null,
      doorPasskeys: { has: async (did) => flags.get(did) === true, set: async (did, has) => void flags.set(did, has) },
      ...(configured
        ? {
            doorPasskeyList: {
              list: async (localpart) =>
                [...kept]
                  .filter(([, owner]) => owner === localpart)
                  .map(([id]) => ({
                    id,
                    createdAt: "2026-12-02T12:00:00.000Z",
                    lastUsedAt: null,
                    unlocks: id === MINE,
                  })),
              forget: async (localpart, id) => {
                if (kept.get(id) !== localpart) return "not_found" as const;
                kept.delete(id);
                return { left: [...kept.values()].filter((owner) => owner === localpart).length };
              },
              forgetRetired: async () => expect.unreachable(),
            },
          }
        : {}),
    });
    const app = internalApi(testDeps({ sessions: signedIn, chat }));
    const call = async (method: string, path: string) => {
      const response = await app.handle(new Request(`http://backend${path}`, { method }));
      return { status: response.status, text: await response.text() };
    };
    return { kept, flags, call };
  };

  test("lists only the caller's passkeys, with whether each unlocks", async () => {
    const { call } = world();
    const answer = await call("GET", "/me/chat/passkeys");
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.text)).toEqual({
      data: [
        { id: MINE, createdAt: "2026-12-02T12:00:00.000Z", lastUsedAt: null, unlocks: true },
        { id: LAST, createdAt: "2026-12-02T12:00:00.000Z", lastUsedAt: null, unlocks: false },
      ],
    });
  });

  test("chat not configured is an empty list", async () => {
    const answer = await world("fresh", false).call("GET", "/me/chat/passkeys");
    expect([answer.status, JSON.parse(answer.text)]).toEqual([200, { data: [] }]);
  });

  test("a delete needs a fresh step-up: 403 passkey_required, and nothing goes", async () => {
    const { call, kept } = world("stale");
    const answer = await call("DELETE", `/me/chat/passkeys/${MINE}`);
    expect([answer.status, (JSON.parse(answer.text) as { code: string }).code]).toEqual([403, "passkey_required"]);
    expect(kept.has(MINE)).toBe(true);
  });

  test("another member's passkey and an unknown id are the same 404", async () => {
    const { call, kept } = world();
    const theirs = await call("DELETE", `/me/chat/passkeys/${THEIRS}`);
    const unknown = await call("DELETE", `/me/chat/passkeys/${"u".repeat(20)}`);
    expect(theirs.status).toBe(404);
    expect(unknown).toEqual(theirs);
    expect(kept.has(THEIRS)).toBe(true);
  });

  test("deletes the caller's passkey; the last one gone clears the flag, so tickets need the step-up again", async () => {
    const { call, kept, flags } = world();
    expect((await call("DELETE", `/me/chat/passkeys/${MINE}`)).status).toBe(204);
    expect(kept.has(MINE)).toBe(false);
    expect(flags.get(ME)).toBe(true);
    expect((await call("DELETE", `/me/chat/passkeys/${LAST}`)).status).toBe(204);
    expect(flags.get(ME)).toBe(false);
  });
});

describe("the lost-everything reset and its history", () => {
  const world = (
    stepUp: (passkeyOnly: boolean) => "fresh" | "passkey_required" | "passkey_missing",
    copyGoes = true,
    media: MediaDeletion = "deleted",
    retiredGo = true,
  ) => {
    const told: string[] = [];
    const deleted: string[] = [];
    const bound = new Set([STATE]);
    const chat = createChat({
      viewerOf: async () => ({ did: ME, sessionId: SESSION_ID }),
      stepUp: async (_headers, options) => stepUp(options?.passkeyOnly === true),
      takeChatReset: async (_headers, state) => bound.delete(state),
      accounts: memoryStore(new Map([[ME, { localpart: LOCAL, state: "ready" }]])),
      sign: async () => "sign-in-ticket",
      server: {
        endDevice: async () => expect.unreachable(),
        forceResetTicket: async (localpart) => `force-reset-${localpart}`,
        deleteHistory: async (localpart) => Boolean(deleted.push(localpart)),
        befriend: async () => expect.unreachable(),
      },
      deleteMedia: async (localpart, which) => (deleted.push(`media ${localpart} ${which}`), media),
      doorPasskeyList: {
        list: async () => expect.unreachable(),
        forget: async () => expect.unreachable(),
        forgetRetired: async (localpart) => (deleted.push(`retired ${localpart}`), retiredGo),
      },
      tell: async (did, notice, topic, requester) =>
        void told.push(`${did} ${notice} ${topic}${requester === undefined ? "" : ` from ${requester}`}`),
      count: async () => null,
      spaceCopies: {
        status: async () => expect.unreachable(),
        save: async () => expect.unreachable(),
        read: async () => expect.unreachable(),
        remove: async (did) => (deleted.push(`copy ${did}`), copyGoes),
      },
      historyMarks: {
        mark: async (did, at) => void deleted.push(`mark ${did} ${at.toISOString()}`),
        deletedAt: async () => expect.unreachable(),
      },
      keyResets: {
        mark: async (did, at) => void told.push(`reset ${did} ${at.toISOString()}`),
        resetAt: async () => expect.unreachable(),
      },
      now: () => new Date("2026-12-03T03:15:42.000Z"),
    });
    const app = internalApi(testDeps({ sessions: signedIn, chat }));
    const ticket = async (body: object) => {
      const response = await app.handle(
        new Request("http://backend/me/chat/tickets", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ state: STATE, stepUp: true, ...body }),
        }),
      );
      return { status: response.status, body: (await response.json()) as { ticket?: string; code?: string } };
    };
    const deleteHistory = async () => {
      const response = await app.handle(new Request("http://backend/me/chat/history", { method: "DELETE" }));
      return {
        status: response.status,
        code: response.status === 204 ? null : ((await response.json()) as { code: string }).code,
      };
    };
    return { told, deleted, ticket, deleteHistory };
  };

  test("a force reset ticket takes the hop's own assertion once, is the erase key's, and is recorded and told", async () => {
    const { told, ticket } = world(() => "fresh");
    expect(await ticket({ forceReset: true })).toEqual({ status: 201, body: { ticket: `force-reset-${LOCAL}` } });
    // Recorded for the people they chat with, and named with the requesting session, which then cannot hide it.
    expect(told).toEqual([
      `reset ${ME} 2026-12-03T03:15:42.000Z`,
      `${ME} chat_key_reset 2026-12-03 03:15 UTC from ${SESSION_ID}`,
    ]);
    // Used up: a second one needs a new assertion, and nothing more is told.
    expect((await ticket({ forceReset: true })).body.code).toBe("passkey_required");
    expect(told).toHaveLength(2);
  });

  test("a force reset with no passkey to confirm with, or with reset too, signs nothing", async () => {
    const missing = world(() => "passkey_missing");
    expect((await missing.ticket({ forceReset: true })).body.code).toBe("passkey_missing");
    const both = world(() => "fresh");
    expect((await both.ticket({ forceReset: true, reset: true })).status).toBe(422);
    expect([...missing.told, ...both.told]).toEqual([]);
  });

  test("deleting the history needs a fresh passkey assertion; another confirmation method does not count", async () => {
    // A step-up by another method (TOTP, an email code): fresh, but not when only a passkey counts.
    const otherMethod = world((passkeyOnly) => (passkeyOnly ? "passkey_required" : "fresh"));
    expect(await otherMethod.deleteHistory()).toEqual({ status: 403, code: "passkey_required" });
    const noPasskey = world(() => "passkey_missing");
    expect(await noPasskey.deleteHistory()).toEqual({ status: 403, code: "passkey_missing" });
    expect([...otherMethod.deleted, ...noPasskey.deleted, ...otherMethod.told]).toEqual([]);
    const withPasskey = world(() => "fresh");
    expect(await withPasskey.deleteHistory()).toEqual({ status: 204, code: null });
    expect(withPasskey.deleted).toEqual([
      `mark ${ME} 2026-12-03T03:15:42.000Z`,
      `copy ${ME}`,
      LOCAL,
      `retired ${LOCAL}`,
      `media ${LOCAL} all`,
    ]);
    expect(withPasskey.told).toEqual([`${ME} chat_history_deleted 2026-12-03 03:15 UTC`]);
  });

  test("retired passkeys the door did not delete answer 503 and tell nothing, so the member tries again", async () => {
    const doorDown = world(() => "fresh", true, "deleted", false);
    expect(await doorDown.deleteHistory()).toEqual({ status: 503, code: "chat_unavailable" });
    expect(doorDown.deleted.at(-1)).toBe(`retired ${LOCAL}`);
    expect(doorDown.told).toEqual([]);
  });

  test("files the bucket did not delete answer 503 and tell nothing, so the member tries again", async () => {
    const bucketDown = world(() => "fresh", true, "unavailable");
    expect(await bucketDown.deleteHistory()).toEqual({ status: 503, code: "chat_unavailable" });
    expect(bucketDown.deleted.at(-1)).toBe(`media ${LOCAL} all`);
    expect(bucketDown.told).toEqual([]);
  });

  test("the key copy in the member's space goes first; while their PDS keeps it, nothing else is deleted", async () => {
    const pdsDown = world(() => "fresh", false);
    expect(await pdsDown.deleteHistory()).toEqual({ status: 503, code: "chat_unavailable" });
    expect(pdsDown.deleted).toEqual([`mark ${ME} 2026-12-03T03:15:42.000Z`, `copy ${ME}`]);
    expect(pdsDown.told).toEqual([]);
  });
});
