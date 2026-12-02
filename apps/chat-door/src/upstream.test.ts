// The door's envelopes are the ones chat-admin and the API accept: kid door, their audience, exactly their fields.
import { expect, test } from "bun:test";
import { verifyEnvelope } from "@unset-sh/chat-envelope";
import { createChatAdmin, createLookups } from "./upstream.ts";

const door = (await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"])) as CryptoKeyPair;
const keys = new Map([["door", door.publicKey]]);
const USER = "a".repeat(24);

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
  expect(await admin.mint(USER, "ABCDEFGHIJ012345")).toEqual({
    token: "t",
    sessionId: "01JDXQ7Y3Z8K4M2N6P9R0S1T2V",
    expiresAt: "2026-12-03T00:00:00.000Z",
  });
  const body = await verifyEnvelope(keys, sent[0]?.envelope ?? "", "chat-admin", new Date());
  expect(body).toMatchObject({ kid: "door", cmd: "mint_session", user: USER, deviceId: "ABCDEFGHIJ012345" });
  expect(Object.keys(body).sort()).toEqual(["aud", "cmd", "deviceId", "exp", "jti", "kid", "user"]);
  expect(sent[0]?.url).toBe("http://chat-admin:8090/commands");
});

test("chat-admin's 409 is a refusal and anything else unanswered is unavailable", async () => {
  const refused = createChatAdmin({
    origin: "http://chat-admin:8090",
    key: door.privateKey,
    fetcher: recorder(() => Response.json({ code: "account_inactive" }, { status: 409 })).fetcher,
  });
  expect(await refused.mint(USER, "ABCDEFGHIJ012345")).toBe("refused");
  const down = createChatAdmin({
    origin: "http://chat-admin:8090",
    key: door.privateKey,
    fetcher: (() => Promise.reject(new Error("down"))) as unknown as typeof fetch,
  });
  expect(await down.mint(USER, "ABCDEFGHIJ012345")).toBe("unavailable");
  expect(await down.revoke(USER, "01JDXQ7Y3Z8K4M2N6P9R0S1T2V")).toBe(false);
});

test("the API's lookups name the viewer; 404 is no answer and anything else unavailable", async () => {
  let status = 200;
  const { sent, fetcher } = recorder(() => Response.json({ localpart: USER }, { status }));
  const lookups = createLookups({ origin: "http://backend:8080", key: door.privateKey, fetcher });
  const viewer = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
  const did = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
  expect(await lookups.contact(viewer, did)).toEqual({ value: USER });
  const body = await verifyEnvelope(keys, sent[0]?.envelope ?? "", "api", new Date());
  expect(body).toMatchObject({ kid: "door", cmd: "contact", viewer, did });
  expect(sent[0]?.url).toBe("http://backend:8080/chat-door/contacts");
  status = 404;
  expect(await lookups.contact(viewer, did)).toBeNull();
  status = 503;
  expect(await lookups.contact(viewer, did)).toBe("unavailable");
});
