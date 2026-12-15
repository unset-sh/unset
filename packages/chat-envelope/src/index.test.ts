import { describe, expect, test } from "bun:test";
import { EnvelopeError, readTicket, signEnvelope, verifyEnvelope } from "./index.ts";

const pair = (await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"])) as CryptoKeyPair;
const other = (await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"])) as CryptoKeyPair;
const keys = new Map([["api", pair.publicKey]]);
const now = new Date("2026-12-02T12:00:00Z");
const at = Math.floor(now.getTime() / 1000);
const body = { aud: "chat-server", jti: crypto.randomUUID(), exp: at + 60, cmd: "end_device", user: "a".repeat(24) };

const refusal = (promise: Promise<unknown>) =>
  promise.then(
    () => "accepted",
    (error: unknown) => (error instanceof EnvelopeError ? error.reason : "threw"),
  );

describe("envelopes", () => {
  test("a signed envelope verifies and carries its signed kid", async () => {
    const token = await signEnvelope(pair.privateKey, "api", body);
    expect(await verifyEnvelope(keys, token, "chat-server", now)).toEqual({ ...body, kid: "api" });
  });

  test("the token is a JWS compact token whose protected header is exactly alg and kid", async () => {
    const [header, payload] = (await signEnvelope(pair.privateKey, "api", body)).split(".");
    expect(JSON.parse(Buffer.from(header ?? "", "base64url").toString())).toEqual({ alg: "Ed25519", kid: "api" });
    expect(JSON.parse(Buffer.from(payload ?? "", "base64url").toString())).toEqual(body);
  });

  test("an unknown key, another key's signature or a changed body is refused", async () => {
    expect(
      await refusal(verifyEnvelope(keys, await signEnvelope(pair.privateKey, "door", body), "chat-server", now)),
    ).toBe("unknown_key");
    expect(
      await refusal(verifyEnvelope(keys, await signEnvelope(other.privateKey, "api", body), "chat-server", now)),
    ).toBe("signature");
    const [header, , signature] = (await signEnvelope(pair.privateKey, "api", body)).split(".");
    const forged = Buffer.from(JSON.stringify({ ...body, user: "b".repeat(24) })).toString("base64url");
    expect(await refusal(verifyEnvelope(keys, `${header}.${forged}.${signature}`, "chat-server", now))).toBe(
      "signature",
    );
    // A kid swapped in the header changes the signed bytes too.
    const door = Buffer.from(JSON.stringify({ alg: "Ed25519", kid: "door" })).toString("base64url");
    const both = new Map([...keys, ["door", other.publicKey]]);
    const [, payload] = (await signEnvelope(pair.privateKey, "api", body)).split(".");
    expect(await refusal(verifyEnvelope(both, `${door}.${payload}.${signature}`, "chat-server", now))).toBe(
      "signature",
    );
  });

  test("another audience, an expired envelope or one living past 60 s is refused", async () => {
    const sign = (fields: object) => signEnvelope(pair.privateKey, "api", { ...body, ...fields });
    expect(await refusal(verifyEnvelope(keys, await sign({}), "chat-door", now))).toBe("audience");
    expect(await refusal(verifyEnvelope(keys, await sign({ exp: at - 1 }), "chat-server", now))).toBe("time");
    expect(await refusal(verifyEnvelope(keys, await sign({ exp: at + 3600 }), "chat-server", now))).toBe("time");
  });

  test("an envelope expiring this second or not yet valid is refused for its time", async () => {
    const sign = (fields: object) => signEnvelope(pair.privateKey, "api", { ...body, ...fields });
    expect(await refusal(verifyEnvelope(keys, await sign({ exp: at }), "chat-server", now))).toBe("time");
    expect(await refusal(verifyEnvelope(keys, await sign({ nbf: at + 30 }), "chat-server", now))).toBe("time");
  });

  test("anything but a compact JWS of a flat object, under exactly {alg, kid}, is malformed", async () => {
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const header = encode({ alg: "Ed25519", kid: "api" });
    // A real signature over each payload, so only the shape can refuse it.
    const signed = async (protectedHeader: object, payload: unknown) => {
      const input = `${encode(protectedHeader)}.${encode(payload)}`;
      const signature = await crypto.subtle.sign("Ed25519", pair.privateKey, new TextEncoder().encode(input));
      return `${input}.${Buffer.from(signature).toString("base64url")}`;
    };
    for (const token of [
      "",
      "a.b",
      "a.b.c.d",
      "x".repeat(5000),
      `${header}.${encode(body)}.%%`,
      await signed({ alg: "Ed25519", kid: "api" }, [1]),
      await signed({ alg: "Ed25519", kid: "api" }, { ...body, nested: { a: 1 } }),
      await signed({ alg: "Ed25519", kid: "api" }, { ...body, jti: "short" }),
      await signed({ alg: "Ed25519", kid: "api" }, { ...body, exp: at + 30.5 }),
      await signed({ alg: "Ed25519", kid: "api" }, { aud: body.aud, jti: body.jti }),
      await signed({ alg: "Ed25519", kid: "api" }, { ...body, aud: [body.aud] }),
      await signed({ alg: "Ed25519", kid: "api" }, { ...body, kid: "door" }),
      await signed({ alg: "Ed25519", kid: "api", typ: "JWT" }, body),
      await signed({ alg: "Ed25519" }, body),
      await signed({ alg: "EdDSA", kid: "api" }, body),
      await signed({ alg: "none", kid: "api" }, body),
    ]) {
      expect(await refusal(verifyEnvelope(keys, token, "chat-server", now))).toBe("malformed");
    }
    expect(
      await refusal(verifyEnvelope(keys, await signed({ alg: "Ed25519", kid: "api" }, body), "chat-server", now)),
    ).toBe("accepted");
  });

  test("signing refuses a value that is not a string or safe integer", async () => {
    for (const fields of [{ exp: 0.5 }, { kid: "door" }]) {
      const signing = signEnvelope(pair.privateKey, "api", { ...body, ...fields });
      expect(await signing.catch((error: unknown) => error)).toBeInstanceOf(TypeError);
    }
  });
});

describe("tickets", () => {
  const ticket = {
    aud: "chat-door",
    jti: crypto.randomUUID(),
    exp: at + 60,
    did: "did:plc:abcdefghijklmnopqrstuvwx",
    localpart: "a".repeat(24),
    sessionRef: "r".repeat(43),
    state: "s".repeat(43),
    gate: "door" as const,
  };
  const read = async (fields: object, kid = "api") =>
    readTicket(
      new Map([[kid, pair.publicKey]]),
      await signEnvelope(pair.privateKey, kid, { ...ticket, ...fields }),
      now,
    );

  test("a ticket's claims are read once its fields are exactly a ticket's", async () => {
    const { aud: _aud, ...claims } = ticket;
    expect(await read({})).toEqual(claims);
    expect((await read({ gate: "reset" }))?.gate).toBe("reset");
  });

  test("another kid, an extra field, end_sessions, a bad localpart or another audience is null", async () => {
    expect(await read({}, "door")).toBeNull();
    expect(await read({ cmd: "end_sessions" })).toBeNull();
    expect(await read({ localpart: "A".repeat(24) })).toBeNull();
    expect(await read({ aud: "chat-server" })).toBeNull();
    expect(await read({ gate: "none" })).toBeNull();
    const endSessions = {
      aud: "chat-door",
      jti: crypto.randomUUID(),
      exp: at + 60,
      cmd: "end_sessions",
      sessionRef: "r".repeat(43),
    };
    expect(await readTicket(keys, await signEnvelope(pair.privateKey, "api", endSessions), now)).toBeNull();
  });
});
