// The door's envelopes are the ones the homeserver and the API accept: kid door, their audience, exactly their fields.
import { expect, test } from "bun:test";
import { verifyEnvelope } from "@unset-sh/chat-envelope";
import { withRequestId } from "@unset-sh/server-kit";
import { createLookups, createSignIn } from "./upstream.ts";

const door = (await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"])) as CryptoKeyPair;
const keys = new Map([["door", door.publicKey]]);
const USER = "a".repeat(24);
const TICKET = "aGVhZGVy.Ym9keQ.c2lnbmF0dXJl";

function recorder(answer: () => Response) {
  const sent: { url: string; envelope: string; body: Record<string, unknown>; headers: Headers }[] = [];
  const fetcher = ((url: URL, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    sent.push({ url: String(url), envelope: String(body.envelope), body, headers: new Headers(init.headers) });
    return Promise.resolve(answer());
  }) as unknown as typeof fetch;
  return { sent, fetcher };
}

test("a sign-in is Synapse's ticket login: the ticket inside the door's envelope, for the door's device", async () => {
  const now = new Date("2026-12-02T12:00:00Z");
  const { sent, fetcher } = recorder(() =>
    Response.json({ access_token: "t", device_id: "ABCDEFGHIJ012345", expires_in_ms: 86_400_000 }),
  );
  const server = createSignIn({ origin: "http://synapse:8008", key: door.privateKey, fetcher, now: () => now });
  expect(await server.logIn(TICKET, USER, "ABCDEFGHIJ012345")).toEqual({
    token: "t",
    expiresAt: "2026-12-03T12:00:00.000Z",
  });
  expect(sent[0]?.url).toBe("http://synapse:8008/_matrix/client/v3/login");
  expect(sent[0]?.body).toMatchObject({
    type: "org.unset.door",
    identifier: { type: "m.id.user", user: USER },
    session: "login",
    device_id: "ABCDEFGHIJ012345",
  });
  const body = await verifyEnvelope(keys, sent[0]?.envelope ?? "", "chat-server", now);
  // The ticket, never a member the door names.
  expect(body).toMatchObject({ kid: "door", ticket: TICKET });
  expect(Object.keys(body).sort()).toEqual(["aud", "exp", "jti", "kid", "ticket"]);

  await server.logOut("t");
  expect(sent[1]?.url).toBe("http://synapse:8008/_matrix/client/v3/logout");
  expect(sent[1]?.headers.get("authorization")).toBe("Bearer t");
});

test("archiving is the door's archive_vault envelope to the module; 409 is a conflict, anything else unavailable", async () => {
  const now = new Date("2026-12-02T12:00:00Z");
  let status = 200;
  const { sent, fetcher } = recorder(() => Response.json({}, { status }));
  const server = createSignIn({ origin: "http://synapse:8008", key: door.privateKey, fetcher, now: () => now });
  expect(await server.archive(USER)).toBe("archived");
  expect(sent[0]?.url).toBe("http://synapse:8008/_synapse/client/unset/archive-vault");
  const body = await verifyEnvelope(keys, sent[0]?.envelope ?? "", "chat-server", now);
  expect(Object.keys(body).sort()).toEqual(["aud", "cmd", "exp", "jti", "kid", "localpart"]);
  expect(body).toMatchObject({ kid: "door", localpart: USER, cmd: "archive_vault" });
  status = 409;
  expect(await server.archive(USER)).toBe("conflict");
  status = 403;
  expect(await server.archive(USER)).toBe("unavailable");
});

test("an account is vaultless only when its key backup and default key both answer 404, read with its token", async () => {
  const asked: { url: string; auth: string | null }[] = [];
  const answering = (status: (url: string) => number) =>
    createSignIn({
      origin: "http://synapse:8008",
      key: door.privateKey,
      fetcher: ((url: URL, init: RequestInit) => {
        asked.push({ url: String(url), auth: new Headers(init.headers).get("authorization") });
        return Promise.resolve(new Response("{}", { status: status(String(url)) }));
      }) as unknown as typeof fetch,
    });
  const userId = `@${USER}:unset.cc`;
  expect(await answering(() => 404).vaultless("t", userId)).toBe(true);
  expect(asked.map((a) => [a.url, a.auth]).sort()).toEqual([
    [`http://synapse:8008/_matrix/client/v3/room_keys/version`, "Bearer t"],
    [
      `http://synapse:8008/_matrix/client/v3/user/%40${USER}%3Aunset.cc/account_data/m.secret_storage.default_key`,
      "Bearer t",
    ],
  ]);
  expect(await answering((url) => (url.includes("room_keys") ? 200 : 404)).vaultless("t", userId)).toBe(false);
  expect(await answering((url) => (url.includes("room_keys") ? 404 : 200)).vaultless("t", userId)).toBe(false);
  expect(await answering(() => 500).vaultless("t", userId)).toBe(false);
  const down = createSignIn({
    origin: "http://synapse:8008",
    key: door.privateKey,
    fetcher: (() => Promise.reject(new Error("down"))) as unknown as typeof fetch,
  });
  expect(await down.vaultless("t", userId)).toBe(false);
});

test("Synapse's 403 is a refusal; another device, any other answer or none is unavailable", async () => {
  const answering = (answer: () => Response) =>
    createSignIn({ origin: "http://synapse:8008", key: door.privateKey, fetcher: recorder(answer).fetcher });
  const forbidden = () => Response.json({ errcode: "M_USER_DEACTIVATED" }, { status: 403 });
  expect(await answering(forbidden).logIn(TICKET, USER, "ABCDEFGHIJ012345")).toBe("refused");
  const limited = () => Response.json({ errcode: "M_LIMIT_EXCEEDED" }, { status: 429 });
  expect(await answering(limited).logIn(TICKET, USER, "ABCDEFGHIJ012345")).toBe("unavailable");
  const otherDevice = () => Response.json({ access_token: "t", device_id: "OTHERDEVICE00000" });
  expect(await answering(otherDevice).logIn(TICKET, USER, "ABCDEFGHIJ012345")).toBe("unavailable");
  const down = createSignIn({
    origin: "http://synapse:8008",
    key: door.privateKey,
    fetcher: (() => Promise.reject(new Error("down"))) as unknown as typeof fetch,
  });
  expect(await down.logIn(TICKET, USER, "ABCDEFGHIJ012345")).toBe("unavailable");
});

test("the API's lookups name the viewer and its session reference; 404 is no answer, anything else unavailable", async () => {
  let status = 200;
  const { sent, fetcher } = recorder(() => Response.json({ localpart: USER }, { status }));
  const lookups = createLookups({ origin: "http://backend:8080", key: door.privateKey, fetcher });
  const viewer = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", sessionRef: "R".repeat(43) };
  const did = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
  expect(await lookups.contact(viewer, did)).toEqual({ value: USER });
  const body = await verifyEnvelope(keys, sent[0]?.envelope ?? "", "api", new Date());
  expect(body).toMatchObject({ kid: "door", cmd: "contact", viewer: viewer.did, sessionRef: viewer.sessionRef, did });
  expect(Object.keys(body).sort()).toEqual(["aud", "cmd", "did", "exp", "jti", "kid", "sessionRef", "viewer"]);
  expect(sent[0]?.url).toBe("http://backend:8080/chat-door/contacts");
  const friendly = createLookups({
    origin: "http://backend:8080",
    key: door.privateKey,
    fetcher: recorder(() => Response.json({ localpart: USER, friend: true })).fetcher,
  });
  expect(await friendly.contact(viewer, did)).toEqual({ value: USER, friend: true });
  status = 404;
  expect(await lookups.contact(viewer, did)).toBeNull();
  status = 503;
  expect(await lookups.contact(viewer, did)).toBe("unavailable");
  const refusing = (code: string) =>
    createLookups({
      origin: "http://backend:8080",
      key: door.privateKey,
      fetcher: recorder(() => Response.json({ code }, { status: 403 })).fetcher,
    });
  expect(await refusing("new_member_limit").contact(viewer, did)).toBe("limited");
  expect(await refusing("untrusted_origin").contact(viewer, did)).toBe("unavailable");
  expect(await refusing("new_member_limit").name(viewer, "abc")).toBe("unavailable");
  const newcomer = createLookups({
    origin: "http://backend:8080",
    key: door.privateKey,
    fetcher: recorder(() => Response.json({ name: "New", newMember: true })).fetcher,
  });
  expect(await newcomer.name(viewer, "abc")).toEqual({ value: "New", newMember: true });
  for (const [keyResetAt, kept] of [
    ["2026-12-10T08:00:00.000Z", true],
    ["not a time", false],
  ] as const) {
    const reset = createLookups({
      origin: "http://backend:8080",
      key: door.privateKey,
      fetcher: recorder(() => Response.json({ name: "Reset", official: false, keyResetAt })).fetcher,
    });
    expect(await reset.name(viewer, "abc")).toEqual({ value: "Reset", ...(kept ? { keyResetAt } : {}) });
  }

  status = 200;
  expect(await lookups.endDevice(viewer, "ABCDEFGHIJ012345")).toBe(true);
  const end = await verifyEnvelope(keys, sent.at(-1)?.envelope ?? "", "api", new Date());
  expect(Object.keys(end).sort()).toEqual(["aud", "cmd", "deviceId", "exp", "jti", "kid", "sessionRef", "viewer"]);
  expect(end).toMatchObject({ cmd: "end_device", viewer: viewer.did, deviceId: "ABCDEFGHIJ012345" });
  expect(sent.at(-1)?.url).toBe("http://backend:8080/chat-door/devices/end");
  status = 503;
  expect(await lookups.endDevice(viewer, "ABCDEFGHIJ012345")).toBe(false);

  status = 200;
  expect(await lookups.setup(viewer, "key_saved")).toBe(true);
  const setup = await verifyEnvelope(keys, sent.at(-1)?.envelope ?? "", "api", new Date());
  expect(Object.keys(setup).sort()).toEqual(["aud", "cmd", "exp", "jti", "kid", "sessionRef", "state", "viewer"]);
  expect(setup).toMatchObject({ cmd: "setup", viewer: viewer.did, state: "key_saved" });
  expect(sent.at(-1)?.url).toBe("http://backend:8080/chat-door/setup");
  status = 503;
  expect(await lookups.setup(viewer, "needs_attention")).toBe(false);

  status = 200;
  const local = "c".repeat(24);
  expect(await lookups.block(viewer, local)).toBe("done");
  const block = await verifyEnvelope(keys, sent.at(-1)?.envelope ?? "", "api", new Date());
  expect(Object.keys(block).sort()).toEqual(["aud", "cmd", "exp", "jti", "kid", "localpart", "sessionRef", "viewer"]);
  expect(block).toMatchObject({ cmd: "block", viewer: viewer.did, localpart: local });
  expect(sent.at(-1)?.url).toBe("http://backend:8080/chat-door/blocks");
  const report = { reason: "spam", earlier: [{ mine: false, at: 1, text: "hi" }] };
  status = 201;
  expect(await lookups.report(viewer, local, report)).toBe("done");
  const reported = await verifyEnvelope(keys, sent.at(-1)?.envelope ?? "", "api", new Date());
  expect(reported).toMatchObject({ cmd: "report", viewer: viewer.did, localpart: local });
  expect(sent.at(-1)?.body).toMatchObject(report);
  expect(sent.at(-1)?.url).toBe("http://backend:8080/chat-door/reports");
  status = 404;
  expect(await lookups.block(viewer, local)).toBe("not_found");
  status = 502;
  expect(await lookups.report(viewer, local, report)).toBe("unavailable");
});

test("the key copy asks name the viewer and what to do; the file rides beside the envelope", async () => {
  const now = new Date();
  const status = { available: true, writable: false, savedAt: null, keyCount: 12 };
  let answer: () => Response = () => Response.json(status);
  const { sent, fetcher } = recorder(() => answer());
  const lookups = createLookups({ origin: "https://api.internal", key: door.privateKey, fetcher });
  const viewer = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", sessionRef: "R".repeat(43) };
  expect(await lookups.spaceCopyStatus(viewer)).toEqual(status);
  answer = () => Response.json({ saved: true });
  expect(await lookups.saveSpaceCopy(viewer, "AAAA", 12)).toBe(true);
  answer = () => Response.json({ file: "AAAA" });
  expect(await lookups.readSpaceCopy(viewer)).toEqual({ value: "AAAA" });
  answer = () => Response.json({ code: "not_found" }, { status: 404 });
  expect(await lookups.readSpaceCopy(viewer)).toBeNull();
  answer = () => Response.json({}, { status: 503 });
  expect(await lookups.readSpaceCopy(viewer)).toBe("unavailable");
  expect(await lookups.spaceCopyStatus(viewer)).toBeNull();
  expect(sent.map((s) => new URL(s.url).pathname)).toEqual([
    "/chat-door/space-copies/status",
    "/chat-door/space-copies",
    "/chat-door/space-copies/read",
    "/chat-door/space-copies/read",
    "/chat-door/space-copies/read",
    "/chat-door/space-copies/status",
  ]);
  expect(sent[1]?.body).toMatchObject({ file: "AAAA", keyCount: 12 });
  for (const [index, op] of [
    [0, "status"],
    [1, "save"],
    [2, "read"],
  ] as const) {
    const body = await verifyEnvelope(keys, sent[index]?.envelope ?? "", "api", now);
    expect(Object.keys(body).sort()).toEqual(["aud", "cmd", "exp", "jti", "kid", "op", "sessionRef", "viewer"]);
    expect(body).toMatchObject({ cmd: "space_copy", viewer: viewer.did, sessionRef: viewer.sessionRef, op });
  }
});

test("an API call made while serving a request carries that request's id", async () => {
  const id = "0f8e2b9c-4d1a-4e6f-9a3b-7c5d1e2f3a4b";
  const { sent, fetcher } = recorder(() => Response.json({ localpart: USER }));
  const lookups = createLookups({ origin: "http://backend:8080", key: door.privateKey, fetcher });
  const viewer = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", sessionRef: "R".repeat(43) };
  await withRequestId(id, () => lookups.contact(viewer, "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb"));
  expect(sent[0]?.headers.get("x-request-id")).toBe(id);
});
