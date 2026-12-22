// How identities are asked for: which egress policy each host falls under, and what each answer comes to. The guard and
// the TXT resolver are stand-ins for the network (T5); identity.test.ts runs the same calls through the real guard.
import { describe, expect, test } from "bun:test";
import { BodyTooLargeError, ConfigError } from "@unset-sh/server-kit";
import { localPlc, NetGuardError, type Policy, type TxtResolver } from "../egress/index.ts";
import { createIdentityNetwork, type IdentityNetworkOptions } from "./identity-network.ts";

type Request = { url: string; timeoutMs: number; maxBytes: number };

function network(options: Partial<IdentityNetworkOptions> = {}, body = new Uint8Array()) {
  const seen: { policy: Policy; url: string; timeoutMs: number; maxBytes: number }[] = [];
  const guard = {
    request: async (policy: Policy, { url, timeoutMs, maxBytes }: Request) => {
      seen.push({ policy, url, timeoutMs, maxBytes });
      return { status: 200, headers: new Headers(), body };
    },
  } as unknown as IdentityNetworkOptions["guard"];
  const plcUrl = new URL("https://plc.directory");
  return { seen, ...createIdentityNetwork({ guard, plcUrl, httpTimeoutMs: 3000, dnsTimeoutMs: 2000, ...options }) };
}
const answering = (resolveTxt: () => Promise<string[][]>) => ({
  createResolver: (): TxtResolver => ({ resolveTxt, cancel: () => undefined }),
});

describe("a request", () => {
  test("goes under the directory's policy for PLC_URL's own origin, and the public one for any other", async () => {
    const { seen, fetch } = network();
    const others = ["https://web.unset.ac/.well-known/did.json", "https://plc.directory.unset.ac/did:plc:x"] as const;
    for (const url of ["https://plc.directory/did:plc:x", ...others]) await fetch(url);
    expect(seen.map(({ policy, url }) => [policy.name, url])).toEqual([
      ["plc", "https://plc.directory/did:plc:x"],
      ["atproto", others[0]],
      ["atproto", others[1]],
    ]);
    for (const { timeoutMs, maxBytes } of seen)
      expect({ timeoutMs, maxBytes }).toEqual({ timeoutMs: 3000, maxBytes: 65_536 });
  });

  test("whose answer is far too large is refused before anyone parses it", async () => {
    const { fetch } = network({}, new Uint8Array(1024 * 1024 + 1));
    expect(await fetch("https://plc.directory/x").catch((error: unknown) => error)).toBeInstanceOf(BodyTooLargeError);
  });
});

describe("PLC_URL", () => {
  test("must be a directory we know, and anything else is a configuration mistake", () => {
    const internalHosts = ["plc.local.unset.sh"];
    for (const plcUrl of [
      "https://plc.example.com",
      "http://plc.directory",
      "http://plc:2583",
      "http://evil:2582",
      "http://plc.local.unset.sh",
    ]) {
      let thrown: unknown;
      try {
        network({ plcUrl: new URL(plcUrl), internalHosts });
      } catch (error) {
        thrown = error;
      }
      expect(thrown, plcUrl).toBeInstanceOf(ConfigError);
      expect((thrown as ConfigError).problems).toEqual([{ key: "PLC_URL", reason: "invalid" }]);
    }
  });

  test("on an internal host goes under the policy that honours those", async () => {
    const { seen, fetch } = network({
      plcUrl: new URL("https://plc.local.unset.sh"),
      internalHosts: ["plc.local.unset.sh"],
    });
    await fetch("https://plc.local.unset.sh/did:plc:abc");
    expect(seen.map(({ policy }) => policy.name)).toEqual(["atproto"]);
  });

  test("of the directory in our own stack goes under the local policy", async () => {
    const { seen, fetch } = network({ plcUrl: new URL("http://plc:2582") });
    await fetch("http://plc:2582/did:plc:abc");
    expect(seen.map(({ policy }) => policy)).toEqual([localPlc]);
  });
});

describe("a TXT lookup", () => {
  test("joins the chunks of each record", async () => {
    const { txt } = network(answering(async () => [["did=did:plc:", "abc"], ["v=spf1"]]));
    expect(await txt("_atproto.alice.unset.ac")).toEqual(["did=did:plc:abc", "v=spf1"]);
  });

  test("answers null for a name without records, and throws when nobody could tell", async () => {
    const failing = (code: string) =>
      network(answering(() => Promise.reject(Object.assign(new Error(code), { code }))));
    for (const code of ["ENOTFOUND", "ENODATA"])
      expect(await failing(code).txt("_atproto.a.unset.ac"), code).toBeNull();
    for (const code of ["ESERVFAIL", "ETIMEOUT"]) {
      expect(
        await failing(code)
          .txt("_atproto.a.unset.ac")
          .catch((error: unknown) => error),
        code,
      ).toBeInstanceOf(NetGuardError);
    }
  });
});
