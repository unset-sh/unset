// The public profile reader against a fake PLC directory: a DID the directory does not know is not_found, an outage is not.
import { describe, expect, test } from "bun:test";
import type { Fetch } from "../egress/library-fetch.ts";
import { createPublicProfiles } from "./public-profile.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";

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
