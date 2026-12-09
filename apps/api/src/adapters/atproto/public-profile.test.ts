// The public profile reader against a fake PLC directory: a DID the directory does not know is not_found, an outage is not.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import type { Fetch } from "../egress/library-fetch.ts";
import { createPublicProfiles } from "./public-profile.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;

const profiles = (plc: () => Response) => {
  const fetch: Fetch = async () => plc();
  return createPublicProfiles({ fetch, plcUrl: new URL("https://plc.test"), dnsTimeoutMs: 100 });
};

describe("a DID the directory does not resolve", () => {
  test("unknown or tombstoned is not_found", async () => {
    for (const status of [404, 410]) {
      expect(await profiles(() => new Response("", { status })).read(DID)).toEqual({ ok: false, reason: "not_found" });
    }
  });

  test("an outage or a rate limit stays unavailable", async () => {
    for (const status of [429, 500, 503]) {
      expect(await profiles(() => new Response("", { status })).read(DID)).toEqual({
        ok: false,
        reason: "unavailable",
      });
    }
    const down = profiles(() => {
      throw new TypeError("network down");
    });
    expect(await down.read(DID)).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("a member who deleted their unset.sh account", () => {
  const didDoc = {
    "@context": ["https://www.w3.org/ns/did/v1"],
    id: DID,
    alsoKnownAs: [],
    service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: "https://pds.test" }],
  };
  const reader = (erased: () => Promise<boolean>) => {
    const asked: string[] = [];
    const fetch: Fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      asked.push(url.host);
      return url.host === "plc.test" ? Response.json(didDoc) : new Response("", { status: 500 });
    };
    const index = { read: async () => undefined, erased, people: async () => [] };
    return {
      asked,
      profiles: createPublicProfiles({ fetch, plcUrl: new URL("https://plc.test"), dnsTimeoutMs: 100, index }),
    };
  };

  test("has no page, and their PDS is not asked", async () => {
    const { asked, profiles } = reader(async () => true);
    const kept = reader(async () => false);
    await kept.profiles.read(DID);
    expect(kept.asked).toContain("pds.test");
    expect(await profiles.read(DID)).toEqual({ ok: false, reason: "not_found" });
    expect(await profiles.pageVisibility(DID)).toBeUndefined();
    expect(asked).not.toContain("pds.test");
  });

  test("is unavailable when the database cannot tell", async () => {
    const { profiles } = reader(() => Promise.reject(new Error("down")));
    expect(await profiles.read(DID)).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("a handle", () => {
  test("is resolved once and then answered from memory", async () => {
    const asked: string[] = [];
    const fetch: Fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      asked.push(url.host);
      return url.pathname === "/.well-known/atproto-did"
        ? new Response(DID)
        : url.host === "plc.test"
          ? new Response("", { status: 404 })
          : new Response("", { status: 500 });
    };
    const profiles = createPublicProfiles({ fetch, plcUrl: new URL("https://plc.test"), dnsTimeoutMs: 100 });
    await profiles.read("alice.example.com");
    await profiles.read("alice.example.com");
    expect(asked.filter((host) => host === "alice.example.com")).toEqual(["alice.example.com"]);
  });
});
