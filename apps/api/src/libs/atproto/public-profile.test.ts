// The public profile reader against a fake PLC directory: a DID the directory does not know is not_found, an outage is not.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import { NetGuardError } from "../egress/index.ts";
import type { Fetch } from "../egress/library-fetch.ts";
import { DEFAULT_STYLE } from "../../domains/profile/style.ts";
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

describe("the member's look", () => {
  const didDoc = {
    "@context": ["https://www.w3.org/ns/did/v1"],
    id: DID,
    alsoKnownAs: [],
    service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: "https://pds.test" }],
  };
  /** The index holds `indexed`; the PDS answers each getRecord with `pds(collection)`. */
  const reader = (indexed: Record<string, unknown>, pds: (collection: string) => Response) => {
    const fetch: Fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.host === "plc.test") return Response.json(didDoc);
      return pds(url.searchParams.get("collection") ?? "");
    };
    const index = {
      read: async (_did: string, collection: string) =>
        collection in indexed ? { ok: true as const, value: indexed[collection] } : undefined,
      erased: async () => false,
      people: async () => [],
    };
    return createPublicProfiles({ fetch, plcUrl: new URL("https://plc.test"), dnsTimeoutMs: 100, index });
  };
  const page = { "sh.unset.actor.profile": { displayName: "Ada" }, "sh.unset.actor.page": { cards: [] } };
  const record = (value: unknown) =>
    Response.json({
      uri: `at://${DID}/sh.unset.actor.style/self`,
      cid: "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi",
      value,
    });
  const missing = () => Response.json({ error: "RecordNotFound", message: "no record" }, { status: 400 });

  test("comes from the index first", async () => {
    const read = await reader({ ...page, "sh.unset.actor.style": { accent: "rose" } }, () => {
      throw new TypeError("the PDS is not asked");
    }).read(DID);
    expect(read).toMatchObject({ ok: true, style: { accent: "rose", typography: "default" } });
  });

  test("comes from the member's PDS when the index has not got it", async () => {
    const read = await reader(page, (collection) =>
      collection === "sh.unset.actor.style" ? record({ typography: "editorial" }) : missing(),
    ).read(DID);
    expect(read).toMatchObject({ ok: true, style: { accent: "default", typography: "editorial" } });
  });

  test("is the default look when it cannot be read, and the page still answers", async () => {
    for (const pds of [() => new Response("", { status: 500 }), missing]) {
      const read = await reader(page, pds).read(DID);
      expect(read).toMatchObject({ ok: true, profile: { displayName: "Ada" }, style: DEFAULT_STYLE });
    }
  });

  test("goes with an account that holds neither a profile nor a page", async () => {
    const read = await reader({ "sh.unset.actor.style": { accent: "green" } }, missing).read(DID);
    expect(read).toMatchObject({ ok: false, reason: "no_records", style: { accent: "green", typography: "default" } });
  });
});

describe("a handle", () => {
  /** Reads the handle twice and answers how often its host was asked, with DNS saying `failure` each time. */
  const readTwice = async (failure: ConstructorParameters<typeof NetGuardError>[0]) => {
    let asked = 0;
    const fetch: Fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.host === "alice.example.com") asked++;
      return url.pathname === "/.well-known/atproto-did" ? new Response(DID) : new Response("", { status: 404 });
    };
    const plcUrl = new URL("https://plc.test");
    const resolveTxt = () => Promise.reject(new NetGuardError(failure));
    const profiles = createPublicProfiles({ fetch, plcUrl, dnsTimeoutMs: 100, resolveTxt });
    await profiles.read("alice.example.com");
    await profiles.read("alice.example.com");
    return asked;
  };

  test("is resolved once and then answered from memory", async () => {
    expect(await readTwice("egress.dns_no_record")).toBe(1);
  });

  test("is looked up again after DNS could not tell", async () => {
    expect(await readTwice("egress.dns_failed")).toBe(2);
  });
});
