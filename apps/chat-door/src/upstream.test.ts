// The door's envelopes are the ones chat-admin and the API accept: kid door, their audience, exactly their fields.
import { expect, test } from "bun:test";
import { verifyEnvelope } from "@unset-sh/chat-envelope";
import { createChatAdmin, createLookups } from "./upstream.ts";

const door = (await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"])) as CryptoKeyPair;
const keys = new Map([["door", door.publicKey]]);
const USER = "a".repeat(24);
const TICKET = "aGVhZGVy.Ym9keQ.c2lnbmF0dXJl";

function recorder(answer: () => Response) {
  const sent: { url: string; envelope: string }[] = [];
  const fetcher = ((url: URL, init: RequestInit) => {
    sent.push({ url: String(url), envelope: (JSON.parse(init.body as string) as { envelope: string }).envelope });
    return Promise.resolve(answer());
  }) as unknown as typeof fetch;
  return { sent, fetcher };
}

test("mint_session and revoke_session go to chat-admin signed by the door", async () => {
  const { sent, fetcher } = recorder(() =>
    Response.json({ token: "t", sessionId: "01JDXQ7Y3Z8K4M2N6P9R0S1T2V", expiresAt: "2026-12-03T00:00:00.000Z" }),
  );
  const admin = createChatAdmin({ origin: "http://chat-admin:8090", key: door.privateKey, fetcher });
  expect(await admin.mint(TICKET, "ABCDEFGHIJ012345")).toEqual({
    token: "t",
    sessionId: "01JDXQ7Y3Z8K4M2N6P9R0S1T2V",
    expiresAt: "2026-12-03T00:00:00.000Z",
  });
  const body = await verifyEnvelope(keys, sent[0]?.envelope ?? "", "chat-admin", new Date());
  // The ticket, never a member the door names.
  expect(body).toMatchObject({ kid: "door", cmd: "mint_session", ticket: TICKET, deviceId: "ABCDEFGHIJ012345" });
  expect(Object.keys(body).sort()).toEqual(["aud", "cmd", "deviceId", "exp", "jti", "kid", "ticket"]);
  expect(sent[0]?.url).toBe("http://chat-admin:8090/commands");
});

test("chat-admin's 409 or ticket refusal is a refusal and anything else unanswered is unavailable", async () => {
  const answering = (status: number, code: string) =>
    createChatAdmin({
      origin: "http://chat-admin:8090",
      key: door.privateKey,
      fetcher: recorder(() => Response.json({ code }, { status })).fetcher,
    });
  expect(await answering(409, "account_inactive").mint(TICKET, "ABCDEFGHIJ012345")).toBe("refused");
  expect(await answering(401, "ticket").mint(TICKET, "ABCDEFGHIJ012345")).toBe("refused");
  expect(await answering(401, "signature").mint(TICKET, "ABCDEFGHIJ012345")).toBe("unavailable");
  const down = createChatAdmin({
    origin: "http://chat-admin:8090",
    key: door.privateKey,
    fetcher: (() => Promise.reject(new Error("down"))) as unknown as typeof fetch,
  });
  expect(await down.mint(TICKET, "ABCDEFGHIJ012345")).toBe("unavailable");
  expect(await down.revoke(USER, "01JDXQ7Y3Z8K4M2N6P9R0S1T2V")).toBe(false);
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
  status = 404;
  expect(await lookups.contact(viewer, did)).toBeNull();
  status = 503;
  expect(await lookups.contact(viewer, did)).toBe("unavailable");
});
