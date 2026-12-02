import { describe, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import { verifyEnvelope } from "@unset-sh/chat-envelope";
import { createTicketSigner } from "../chat-admin/index.ts";
import { createChatCount, createEndDoorSessions } from "./index.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const answer =
  (body: unknown, status = 200) =>
  async () =>
    new Response(JSON.stringify(body), { status });

describe("the door's count", () => {
  test("asks the count port for the member and passes a whole number on", async () => {
    const asked: string[] = [];
    const count = createChatCount({
      origin: "http://chat-door:8091",
      fetch: async (input) => {
        asked.push(String(input));
        return new Response(JSON.stringify({ unread: 3 }));
      },
    });
    expect(await count(DID)).toBe(3);
    expect(asked).toEqual([`http://chat-door:8091/count?did=${encodeURIComponent(DID)}`]);
  });

  test("anything else is no count", async () => {
    for (const fetch of [
      answer({ unread: null }),
      answer({ unread: -1 }),
      answer({ unread: 1.5 }),
      answer({ unread: "2" }),
      answer({ unread: 2 }, 500),
      async () => new Response("not json"),
      async () => {
        throw new Error("egress.timeout");
      },
    ]) {
      expect(await createChatCount({ origin: "http://chat-door:8091", fetch })(DID)).toBeNull();
    }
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
