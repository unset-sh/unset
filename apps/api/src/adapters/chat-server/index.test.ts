// The API's chat keys and envelopes, checked with the verifier the door uses (packages/chat-envelope), and how the
// homeserver client reads Synapse's answers. Keys are generated per run; no real key is in the repository. Against a
// real Synapse: apps/chat-server-policy/test/server-ops.test.ts.
import { describe, expect, test } from "bun:test";
import { API_ROLE, roleOf, verifyEnvelope } from "@unset-sh/chat-envelope";
import type { Did } from "../../domains/identity/index.ts";
import type { Localpart, MediaId } from "../../domains/chat/account.ts";
import { parseDoorState, ticketBody } from "../../domains/chat/ticket.ts";
import { createChatServer, createTicketSigner, ed25519KeyFile, importSigningKey } from "./index.ts";

const pair = () => crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]) as Promise<CryptoKeyPair>;
const pemOf = async (key: CryptoKey) =>
  `-----BEGIN PRIVATE KEY-----\n${Buffer.from(await crypto.subtle.exportKey("pkcs8", key)).toString("base64")}\n-----END PRIVATE KEY-----\n`;
const LOCAL = "d".repeat(24) as Localpart;
const NOW = new Date("2026-12-02T12:00:00Z");
const API = "api.0a1b2c3d";
const ERASE = "erase.0a1b2c3d";

describe("ed25519KeyFile", () => {
  test("takes an Ed25519 PKCS #8 PEM and nothing else", async () => {
    const field = ed25519KeyFile();
    const pem = await pemOf((await pair()).privateKey);
    expect(field.parse(pem)?.reveal()).toBe(pem);
    const p256 = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
    ])) as CryptoKeyPair;
    expect(field.parse(await pemOf(p256.privateKey))).toBeUndefined();
    expect(field.parse("not a key")).toBeUndefined();
  });

  test("imports to a signing key the matching public key verifies", async () => {
    const { privateKey, publicKey } = await pair();
    const parsed = ed25519KeyFile().parse(await pemOf(privateKey));
    if (parsed === undefined) throw new Error("key refused");
    const signing = await importSigningKey(API_ROLE, parsed);
    const signer = createTicketSigner(signing);
    const state = parseDoorState("S".repeat(43));
    if (state === null) throw new Error("state");
    const ticket = await signer(
      ticketBody(
        { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did, localpart: LOCAL, sessionRef: "r", state, gate: "passkey" },
        NOW,
      ),
    );
    const keys = new Map([[signing.kid, publicKey]]);
    const body = await verifyEnvelope(keys, ticket, "chat-door", NOW);
    expect(roleOf(body.kid)).toBe(API_ROLE);
    expect(body).toMatchObject({ kid: signing.kid, localpart: LOCAL, state, exp: NOW.getTime() / 1000 + 60 });
    // Past its 60 seconds, or for another audience, the door refuses it.
    await expect(verifyEnvelope(keys, ticket, "chat-door", new Date(NOW.getTime() + 61_000))).rejects.toThrow("time");
    await expect(verifyEnvelope(keys, ticket, "chat-server", NOW)).rejects.toThrow("audience");
    // Another key does not open it.
    await expect(
      verifyEnvelope(new Map([[signing.kid, (await pair()).publicKey]]), ticket, "chat-door", NOW),
    ).rejects.toThrow("signature");
  });
});

describe("createChatServer", () => {
  const server = async (answer: (path: string, body: Record<string, unknown>) => Response) => {
    const { privateKey, publicKey } = await pair();
    const sent: { path: string; body: Record<string, unknown> }[] = [];
    const chat = createChatServer({
      origin: "http://synapse:8008",
      sign: createTicketSigner({ key: privateKey, kid: API }),
      now: () => NOW,
      fetch: async (url, init) => {
        const path = new URL(String(url)).pathname;
        const body = init?.body === undefined ? {} : (JSON.parse(String(init.body)) as Record<string, unknown>);
        sent.push({ path, body });
        return answer(path, body);
      },
    });
    return { chat, sent, publicKey };
  };

  /** Synapse's answers: a login token for the server ticket, a token for the login, `rest` for the others. */
  const signsIn = (rest: (path: string) => Response) => (path: string) =>
    path.endsWith("/server-login")
      ? Response.json({ login_token: "l" })
      : path.endsWith("/login")
        ? Response.json({ access_token: "t" })
        : rest(path);

  test("trades a server ticket for a login token, signs in on the device with it, then logs it out", async () => {
    const { chat, sent, publicKey } = await server(signsIn(() => Response.json({})));
    expect(await chat.endDevice(LOCAL, "ABCDEFGHIJ012345")).toBe(true);
    expect(sent.map((s) => s.path)).toEqual([
      "/_synapse/client/unset/server-login",
      "/_matrix/client/v3/login",
      "/_matrix/client/v3/logout",
    ]);
    expect(Object.keys(sent[0]?.body ?? {})).toEqual(["ticket"]);
    const ticket = await verifyEnvelope(new Map([[API, publicKey]]), String(sent[0]?.body.ticket), "chat-server", NOW);
    expect(Object.keys(ticket).sort()).toEqual(["aud", "exp", "jti", "kid", "localpart"]);
    expect(ticket.localpart).toBe(LOCAL);
    expect(sent[1]?.body).toEqual({ type: "m.login.token", token: "l", device_id: "ABCDEFGHIJ012345" });
  });

  test("creating the user is a sign-in on a fresh device, logged out at once, so no device is left", async () => {
    const { chat, sent } = await server(signsIn(() => Response.json({})));
    expect(await chat.create(LOCAL)).toBe(true);
    expect(sent.map((s) => s.path)).toEqual([
      "/_synapse/client/unset/server-login",
      "/_matrix/client/v3/login",
      "/_matrix/client/v3/logout",
    ]);
    expect(String(sent[1]?.body.device_id)).toMatch(/^[A-Z0-9]{16}$/);
    const down = await server(() => Response.json({}, { status: 502 }));
    expect(await down.chat.create(LOCAL)).toBe(false);
  });

  test("ending every device signs in on each and logs it out: no user-interactive auth", async () => {
    const { chat, sent } = await server(
      signsIn((path) =>
        path.endsWith("/devices")
          ? Response.json({ devices: [{ device_id: "AAAA" }, { device_id: "BBBB" }] })
          : Response.json({}),
      ),
    );
    expect(await chat.endDevices(LOCAL)).toBe(true);
    const logins = sent.filter((s) => s.path.endsWith("/login")).map((s) => s.body.device_id);
    expect(logins.slice(1)).toEqual(["AAAA", "BBBB"]);
    expect(sent.filter((s) => s.path.endsWith("/logout"))).toHaveLength(3);
    expect(sent.some((s) => s.path.endsWith("/delete_devices"))).toBe(false);
  });

  test("deactivating answers its user-interactive auth with an erase ticket for that session, and only with one", async () => {
    const erase = await pair();
    const deactivate = (auth: unknown) =>
      auth === undefined ? Response.json({ session: "S1", flows: [] }, { status: 401 }) : Response.json({});
    const sent: { path: string; body: Record<string, unknown> }[] = [];
    const chat = createChatServer({
      origin: "http://synapse:8008",
      sign: createTicketSigner({ key: (await pair()).privateKey, kid: API }),
      signErase: createTicketSigner({ key: erase.privateKey, kid: ERASE }),
      now: () => NOW,
      fetch: async (url, init) => {
        const path = new URL(String(url)).pathname;
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        sent.push({ path, body });
        return path.endsWith("/deactivate") ? deactivate(body.auth) : signsIn(() => Response.json({}))(path);
      },
    });
    expect(await chat.deactivate(LOCAL)).toBe(true);
    const auth = sent.findLast((s) => s.path.endsWith("/deactivate"))?.body.auth as Record<string, unknown>;
    expect(auth).toMatchObject({ type: "org.unset.erase", identifier: { user: LOCAL }, session: "S1" });
    const ticket = await verifyEnvelope(new Map([[ERASE, erase.publicKey]]), String(auth.ticket), "chat-server", NOW);
    expect(ticket).toMatchObject({ kid: ERASE, localpart: LOCAL });
    // Without the erase key, the server ticket never answers it.
    const { chat: keyless, sent: keylessSent } = await server(
      signsIn((path) => (path.endsWith("/deactivate") ? deactivate(undefined) : Response.json({}))),
    );
    expect(await keyless.deactivate(LOCAL)).toBe(false);
    expect(keylessSent.filter((s) => s.path.endsWith("/deactivate"))).toHaveLength(1);
  });

  test("a force reset ticket is the erase key's, cmd force_reset, and there is none without that key", async () => {
    const erase = await pair();
    const chat = createChatServer({
      origin: "http://synapse:8008",
      sign: createTicketSigner({ key: (await pair()).privateKey, kid: API }),
      signErase: createTicketSigner({ key: erase.privateKey, kid: ERASE }),
      now: () => NOW,
      fetch: async () => expect.unreachable(),
    });
    const ticket = await chat.forceResetTicket(LOCAL);
    const body = await verifyEnvelope(new Map([[ERASE, erase.publicKey]]), String(ticket), "chat-server", NOW);
    expect(Object.keys(body).sort()).toEqual(["aud", "cmd", "exp", "jti", "kid", "localpart"]);
    expect(body).toMatchObject({ kid: ERASE, localpart: LOCAL, cmd: "force_reset" });
    const { chat: keyless } = await server(() => expect.unreachable());
    expect(await keyless.forceResetTicket(LOCAL)).toBeNull();
  });

  test("deleting history deletes every version below the current one by number, whatever the archive says", async () => {
    const methods: string[] = [];
    const answer = (path: string, method: string) => {
      if (path.endsWith("/whoami")) return Response.json({ user_id: `@${LOCAL}:unset.test` });
      if (path.endsWith("/room_keys/version") && method === "GET") return Response.json({ version: "4" });
      if (path.endsWith("/room_keys/version/2")) return Response.json({ errcode: "M_NOT_FOUND" }, { status: 404 });
      return Response.json({});
    };
    const chat = createChatServer({
      origin: "http://synapse:8008",
      sign: createTicketSigner({ key: (await pair()).privateKey, kid: API }),
      now: () => NOW,
      fetch: async (url, init) => {
        const path = new URL(String(url)).pathname;
        methods.push(`${init?.method} ${path.replace("/_matrix/client/v3", "")}`);
        return signsIn((p) => answer(p, String(init?.method)))(path);
      },
    });
    expect(await chat.deleteHistory(LOCAL)).toBe(true);
    const archive = `/user/${encodeURIComponent(`@${LOCAL}:unset.test`)}/account_data/sh.unset.chat.archived_vaults`;
    // The archive is never read, so an emptied or tampered one cannot spare a version.
    expect(methods.filter((m) => !m.includes("login"))).toEqual([
      "GET /account/whoami",
      "GET /room_keys/version",
      "DELETE /room_keys/version/1",
      "DELETE /room_keys/version/2",
      "DELETE /room_keys/version/3",
      `PUT ${archive}`,
      "POST /logout",
    ]);
  });

  test("deleting every backup deletes the current version too, then empties the archive", async () => {
    const methods: string[] = [];
    const chat = createChatServer({
      origin: "http://synapse:8008",
      sign: createTicketSigner({ key: (await pair()).privateKey, kid: API }),
      now: () => NOW,
      fetch: async (url, init) => {
        const path = new URL(String(url)).pathname;
        methods.push(`${init?.method} ${path.replace("/_matrix/client/v3", "")}`);
        return signsIn((p) => {
          if (p.endsWith("/whoami")) return Response.json({ user_id: `@${LOCAL}:unset.test` });
          if (p.endsWith("/room_keys/version") && init?.method === "GET") return Response.json({ version: "2" });
          return Response.json({});
        })(path);
      },
    });
    expect(await chat.deleteAllBackups(LOCAL)).toBe(true);
    const archive = `/user/${encodeURIComponent(`@${LOCAL}:unset.test`)}/account_data/sh.unset.chat.archived_vaults`;
    expect(methods.filter((m) => !m.includes("login"))).toEqual([
      "GET /account/whoami",
      "GET /room_keys/version",
      "DELETE /room_keys/version/1",
      "DELETE /room_keys/version/2",
      `PUT ${archive}`,
      "POST /logout",
    ]);
  });

  test("what the server holds lists the member's devices without the API's own sign-in or any address", async () => {
    let own = "";
    const chat = createChatServer({
      origin: "http://synapse:8008",
      sign: createTicketSigner({ key: (await pair()).privateKey, kid: API }),
      now: () => NOW,
      fetch: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === "/_matrix/client/v3/login")
          own = String((JSON.parse(String(init?.body)) as { device_id: string }).device_id);
        return signsIn((p) => {
          if (p.endsWith("/devices"))
            return Response.json({
              devices: [
                { device_id: own, display_name: null, last_seen_ip: "10.0.0.1" },
                {
                  device_id: "PHONE",
                  display_name: "unset chat",
                  last_seen_ts: 1_700_000_000_000,
                  last_seen_ip: "10.0.0.2",
                },
              ],
            });
          if (p.endsWith("/joined_rooms")) return Response.json({ joined_rooms: ["!a:unset.test", "!b:unset.test"] });
          return Response.json({});
        })(path);
      },
    });
    expect(await chat.held(LOCAL)).toEqual({
      devices: [{ name: "unset chat", lastSeenAt: new Date(1_700_000_000_000) }],
      joinedRooms: 2,
    });
  });

  test("ignoring adds the partner to the member's ignored users and keeps the rest; un-ignoring takes them off", async () => {
    const OTHER_LOCAL = "f".repeat(24) as Localpart;
    const written: unknown[] = [];
    const chat = createChatServer({
      origin: "http://synapse:8008",
      sign: createTicketSigner({ key: (await pair()).privateKey, kid: API }),
      now: () => NOW,
      fetch: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (init?.method === "PUT") written.push(JSON.parse(String(init.body)));
        return signsIn((p) => {
          if (p.endsWith("/whoami")) return Response.json({ user_id: `@${LOCAL}:unset.test` });
          if (p.endsWith("/m.ignored_user_list") && init?.method !== "PUT")
            return Response.json(written.at(-1) ?? { ignored_users: { "@someone:unset.test": {} } });
          return Response.json({});
        })(path);
      },
    });
    expect(await chat.ignore(LOCAL, [OTHER_LOCAL], true)).toBe(true);
    expect(await chat.ignore(LOCAL, [OTHER_LOCAL], false)).toBe(true);
    expect(written).toEqual([
      { ignored_users: { "@someone:unset.test": {}, [`@${OTHER_LOCAL}:unset.test`]: {} } },
      { ignored_users: { "@someone:unset.test": {} } },
    ]);
    // Already listed: nothing is written, so a sync at every ticket costs no write.
    expect(await chat.ignore(LOCAL, ["someone" as Localpart], true)).toBe(true);
    expect(written).toHaveLength(2);
  });

  test("the sign-in is logged out when a call throws or Synapse errs mid-job", async () => {
    for (const fail of [
      () => Promise.reject(new Error("reset")),
      () => Promise.resolve(Response.json({}, { status: 500 })),
    ]) {
      const paths: string[] = [];
      const chat = createChatServer({
        origin: "http://synapse:8008",
        sign: createTicketSigner({ key: (await pair()).privateKey, kid: API }),
        now: () => NOW,
        fetch: async (url) => {
          const path = new URL(String(url)).pathname;
          paths.push(path);
          if (path.endsWith("/m.ignored_user_list")) return fail();
          return signsIn((p) =>
            p.endsWith("/whoami") ? Response.json({ user_id: `@${LOCAL}:unset.test` }) : Response.json({}),
          )(path);
        },
      });
      expect(await chat.ignore(LOCAL, ["f".repeat(24) as Localpart], true)).toBe(false);
      expect(paths.at(-1)).toBe("/_matrix/client/v3/logout");
    }
  });

  test("the member's uploads are listed and deleted with the erase key's media tickets, never a sign-in", async () => {
    const erase = await pair();
    const sent: { path: string; ticket: string }[] = [];
    const ID = "AbCdEfGhIjKlMnOpQrStUvWx";
    let answer = () =>
      Response.json({ media: [{ media_id: ID, key: `local_content/Ab/Cd/${ID.slice(4)}` }], deleted: [ID] });
    const chat = createChatServer({
      origin: "http://synapse:8008",
      sign: createTicketSigner({ key: (await pair()).privateKey, kid: API }),
      signErase: createTicketSigner({ key: erase.privateKey, kid: ERASE }),
      now: () => NOW,
      fetch: async (url, init) => {
        sent.push({ path: new URL(String(url)).pathname, ticket: JSON.parse(String(init?.body)).ticket });
        return answer();
      },
    });
    expect(await chat.listMedia(LOCAL, "all")).toEqual([
      { mediaId: ID as MediaId, key: `local_content/Ab/Cd/${ID.slice(4)}` },
    ]);
    expect(await chat.forgetMedia(LOCAL, [ID as MediaId])).toBe(true);
    expect(sent.map((s) => s.path)).toEqual(Array(2).fill("/_synapse/client/unset/media/delete"));
    const keys = new Map([[ERASE, erase.publicKey]]);
    const [listed, forgot] = await Promise.all(sent.map((s) => verifyEnvelope(keys, s.ticket, "chat-server", NOW)));
    expect(listed).toMatchObject({ kid: ERASE, localpart: LOCAL, cmd: "list_media", media: "*" });
    expect(forgot).toMatchObject({ kid: ERASE, localpart: LOCAL, cmd: "delete_media", media: ID });
    // A key that is not the provider's form is no answer: the API never deletes a key Synapse made up.
    answer = () => Response.json({ media: [{ media_id: ID, key: "local_content/../../unset/x" }] });
    expect(await chat.listMedia(LOCAL, "all")).toBeNull();
    // Refused for a named id is another member's upload; for "all" it is no answer.
    answer = () => Response.json({ errcode: "M_FORBIDDEN" }, { status: 403 });
    expect(await chat.listMedia(LOCAL, [ID as MediaId])).toBe("not_yours");
    expect(await chat.listMedia(LOCAL, "all")).toBeNull();
    expect(await chat.forgetMedia(LOCAL, [ID as MediaId])).toBe(false);
    // Without the erase key nothing is asked.
    const keyless = await server(() => expect.unreachable());
    expect([
      await keyless.chat.listMedia(LOCAL, "all"),
      await keyless.chat.forgetMedia(LOCAL, [ID as MediaId]),
    ]).toEqual([null, false]);
  });

  test("deleting history stops at a version it could not delete, and keeps the archive for the retry", async () => {
    const methods: string[] = [];
    const chat = createChatServer({
      origin: "http://synapse:8008",
      sign: createTicketSigner({ key: (await pair()).privateKey, kid: API }),
      now: () => NOW,
      fetch: async (url, init) => {
        const path = new URL(String(url)).pathname;
        methods.push(`${init?.method} ${path.replace("/_matrix/client/v3", "")}`);
        return signsIn((p) => {
          if (p.endsWith("/whoami")) return Response.json({ user_id: `@${LOCAL}:unset.test` });
          if (p.endsWith("/room_keys/version")) return Response.json({ version: "3" });
          if (p.endsWith("/room_keys/version/1")) return Response.json({}, { status: 502 });
          return Response.json({});
        })(path);
      },
    });
    expect(await chat.deleteHistory(LOCAL)).toBe(false);
    expect(methods.some((m) => m.startsWith("PUT"))).toBe(false);
    expect(methods).not.toContain("DELETE /room_keys/version/2");
  });

  test("an account Synapse deactivated has nothing to end; a refusal, an error or no answer is false", async () => {
    const deactivated = await server((path) =>
      path.endsWith("/server-login")
        ? Response.json({ login_token: "l" })
        : Response.json({ errcode: "M_USER_DEACTIVATED" }, { status: 403 }),
    );
    expect(await deactivated.chat.endDevices(LOCAL)).toBe(true);
    expect(await deactivated.chat.deactivate(LOCAL)).toBe(true);
    const refused = await server(() => Response.json({ errcode: "M_FORBIDDEN" }, { status: 403 }));
    expect(await refused.chat.endDevice(LOCAL, "ABCDEFGHIJ012345")).toBe(false);
    const down = await server(() => {
      throw new Error("connection refused");
    });
    expect(await down.chat.deactivate(LOCAL)).toBe(false);
  });
});
