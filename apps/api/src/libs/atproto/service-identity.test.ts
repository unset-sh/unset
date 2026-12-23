import { describe, expect, test } from "bun:test";
import { verifySignature } from "@atproto/crypto";
import { ConfigError, Secret } from "@unset-sh/server-kit";
import { loadServiceIdentity, serviceDid } from "./service-identity.ts";

const KEY = new Secret("1f".repeat(32));
const decode = (part: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;

describe("unset's service identity", () => {
  test("is did:web at an https origin without a port, and nowhere else", () => {
    expect(serviceDid("https://staging.unset.sh")).toBe("did:web:staging.unset.sh");
    expect(serviceDid("https://unset.test:8443")).toBeUndefined();
    expect(serviceDid("http://127.0.0.1:5173")).toBeUndefined();
  });

  test("has none without a key, or where the origin can't carry one", async () => {
    expect(await loadServiceIdentity("https://staging.unset.sh", undefined)).toBeUndefined();
    expect(await loadServiceIdentity("http://127.0.0.1:5173", KEY)).toBeUndefined();
  });

  test("names our own PDS where we run one", async () => {
    const identity = await loadServiceIdentity("https://staging.unset.sh", KEY, { pds: "https://pds.unset.test/" });
    expect(identity?.document().service[0]?.serviceEndpoint).toBe("https://pds.unset.test");
  });

  test("refuses a key that isn't 32 bytes of hex", async () => {
    await expect(loadServiceIdentity("https://staging.unset.sh", new Secret("not-a-key"))).rejects.toBeInstanceOf(
      ConfigError,
    );
  });

  test("publishes its #atproto key and signs service auth that key verifies", async () => {
    const identity = await loadServiceIdentity("https://staging.unset.sh", KEY, { now: () => 1_800_000_000_000 });
    if (identity === undefined) throw new Error("no identity");
    expect(identity.document()).toMatchObject({
      alsoKnownAs: ["at://staging.unset.sh"],
      service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: "https://staging.unset.sh" }],
    });
    const [method] = identity.document().verificationMethod;
    expect(method?.id).toBe("did:web:staging.unset.sh#atproto");

    const jwt = await identity.signServiceJwt({
      aud: "did:web:groups.staging.unset.ac",
      lxm: "org.atgrp.internal.redeemAdmission",
      sub: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
      ttlS: 600,
    });
    const [header = "", payload = "", signature = ""] = jwt.split(".");
    expect(decode(header)).toEqual({ typ: "JWT", alg: "ES256K" });
    expect(decode(payload)).toMatchObject({
      iss: "did:web:staging.unset.sh",
      aud: "did:web:groups.staging.unset.ac",
      lxm: "org.atgrp.internal.redeemAdmission",
      sub: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
      iat: 1_800_000_000,
      exp: 1_800_000_600,
    });
    const signed = new TextEncoder().encode(`${header}.${payload}`);
    const didKey = `did:key:${method?.publicKeyMultibase}`;
    expect(await verifySignature(didKey, signed, Buffer.from(signature, "base64url"))).toBe(true);
  });
});
