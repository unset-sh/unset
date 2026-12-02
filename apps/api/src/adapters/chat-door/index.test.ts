import { describe, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import { verifyEnvelope } from "@unset-sh/chat-envelope";
import { createTicketSigner } from "../chat-server/index.ts";
import type { Localpart } from "../../domains/chat/account.ts";
import { COUNT_BUDGET_MS, createChatCount, createEndDoorSessions, createEraseAtDoor } from "./index.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const answer =
  (body: unknown, status = 200) =>
  async () =>
    new Response(JSON.stringify(body), { status });

const countKeys = (await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"])) as CryptoKeyPair;

describe("the door's count", () => {
  const NOW = new Date("2026-12-02T12:00:00Z");
  const keys = countKeys;
  const sign = createTicketSigner(keys.privateKey);

  test("posts one count envelope for the member, signed as kid api for the door, and passes a whole number on", async () => {
    const asked: { url: string; method: string; envelope: string }[] = [];
    const count = createChatCount({
      origin: "http://chat-door:8091",
      sign,
      now: () => NOW,
      fetch: async (input, init) => {
        const { envelope } = JSON.parse(String(init?.body)) as { envelope: string };
        asked.push({ url: String(input), method: String(init?.method), envelope });
        return new Response(JSON.stringify({ unread: 3 }));
      },
    });
    expect(await count(DID)).toBe(3);
    expect(asked.map(({ url, method }) => `${method} ${url}`)).toEqual(["POST http://chat-door:8091/count"]);
    const body = await verifyEnvelope(new Map([["api", keys.publicKey]]), asked[0]?.envelope ?? "", "chat-door", NOW);
    expect(Object.keys(body).sort()).toEqual(["aud", "cmd", "did", "exp", "jti", "kid"]);
    expect(body).toMatchObject({ kid: "api", cmd: "count", did: DID });
  });

  test("anything else is no count", async () => {
    for (const fetch of [
      answer({ unread: null }),
      answer({ unread: -1 }),
      answer({ unread: 1.5 }),
      answer({ unread: "2" }),
      answer({ unread: 2 }, 500),
      answer({ code: "refused" }, 401),
      async () => new Response("not json"),
      async () => {
        throw new Error("egress.timeout");
      },
    ]) {
      expect(await createChatCount({ origin: "http://chat-door:8091", fetch, sign })(DID)).toBeNull();
    }
  });

  test("a door that does not answer within the budget is no count, after about the budget", async () => {
    // A hung door: the answer never comes, and only the request's own signal ends the wait.
    const hung = (_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    const started = performance.now();
    expect(await createChatCount({ origin: "http://chat-door:8091", fetch: hung, sign })(DID)).toBeNull();
    const waited = performance.now() - started;
    expect(COUNT_BUDGET_MS).toBe(300);
    expect(waited).toBeGreaterThanOrEqual(COUNT_BUDGET_MS - 20);
    expect(waited).toBeLessThan(1_000);
  });
});

describe("end_sessions to the door", () => {
  const REF = "R".repeat(43);
  const NOW = new Date("2026-12-02T12:00:00Z");

  test("posts one envelope, signed as kid api for the door, naming only the session reference", async () => {
    const keys = (await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"])) as CryptoKeyPair;
    const sent: { url: string; method: string; envelope: string }[] = [];
    const end = createEndDoorSessions({
      origin: "http://chat-door:8090",
      sign: createTicketSigner(keys.privateKey),
      now: () => NOW,
      fetch: async (input, init) => {
        const { envelope } = JSON.parse(String(init?.body)) as { envelope: string };
        sent.push({ url: String(input), method: String(init?.method), envelope });
        return new Response(JSON.stringify({ ended: true }));
      },
    });
    expect(await end(REF)).toBe(true);
    expect(sent.map(({ url, method }) => [url, method])).toEqual([["http://chat-door:8090/sessions/end", "POST"]]);
    const body = await verifyEnvelope(new Map([["api", keys.publicKey]]), sent[0]?.envelope ?? "", "chat-door", NOW);
    expect(Object.keys(body).sort()).toEqual(["aud", "cmd", "exp", "jti", "kid", "sessionRef"]);
    expect(body).toMatchObject({ kid: "api", cmd: "end_sessions", sessionRef: REF });
  });

  test("anything but the door's 200 is not ended", async () => {
    for (const fetch of [
      async () => new Response("{}", { status: 503 }),
      async () => new Response("{}", { status: 401 }),
      async () => {
        throw new Error("egress.connect");
      },
    ]) {
      const end = createEndDoorSessions({ origin: "http://chat-door:8090", sign: async () => "e", fetch });
      expect(await end(REF)).toBe(false);
    }
  });
});

describe("erase to the door", () => {
  const LOCAL = "a".repeat(24) as Localpart;
  const NOW = new Date("2026-12-02T12:00:00Z");

  test("posts one envelope, signed as kid api for the door, naming only the localpart; only a 200 is erased", async () => {
    const keys = (await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"])) as CryptoKeyPair;
    const sent: { url: string; envelope: string }[] = [];
    let status = 200;
    const erase = createEraseAtDoor({
      origin: "http://chat-door:8090",
      sign: createTicketSigner(keys.privateKey),
      now: () => NOW,
      fetch: async (input, init) => {
        sent.push({ url: String(input), envelope: (JSON.parse(String(init?.body)) as { envelope: string }).envelope });
        return new Response("{}", { status });
      },
    });
    expect(await erase(LOCAL)).toBe(true);
    expect(sent[0]?.url).toBe("http://chat-door:8090/accounts/erase");
    const body = await verifyEnvelope(new Map([["api", keys.publicKey]]), sent[0]?.envelope ?? "", "chat-door", NOW);
    expect(Object.keys(body).sort()).toEqual(["aud", "cmd", "exp", "jti", "kid", "localpart"]);
    expect(body).toMatchObject({ kid: "api", cmd: "erase", localpart: LOCAL });
    status = 503;
    expect(await erase(LOCAL)).toBe(false);
  });
});
