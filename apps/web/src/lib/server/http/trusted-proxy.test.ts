// The trusted proxy: the client address from the one configured header, only from the edge, rightmost first.
import { BlockList } from "node:net";
import { describe, expect, test } from "vitest";
import { createClientIpResolver, createEdgeRequestId, type ProxySettings } from "./trusted-proxy.ts";

const HEADER: ProxySettings = {
  TRUSTED_PROXY_MODE: "header",
  TRUSTED_PROXY_HEADER: "x-forwarded-for",
  TRUSTED_PROXY_CIDRS: ["10.0.0.0/8", "fd00::/8"],
  TRUSTED_PROXY_HOPS: 1,
};
const EDGE = "10.0.0.2";

function resolver(settings: Partial<ProxySettings> = {}) {
  let untrusted = 0;
  const resolve = createClientIpResolver({ ...HEADER, ...settings }, () => {
    untrusted += 1;
  });
  /** The resolved rate key; `peer` null means the socket gave no address. */
  const key = (headers: Record<string, string> | Headers, peer: string | null = EDGE) =>
    resolve(headers instanceof Headers ? headers : new Headers(headers), peer ?? undefined)?.rateKey() ?? null;
  return { key, untrusted: () => untrusted };
}

describe("header mode", () => {
  test("header_rightmost", () => {
    const { key } = resolver();
    expect(key({ "x-forwarded-for": "1.1.1.1, 9.9.9.9" })).toBe("9.9.9.9");
    expect(key({ "x-forwarded-for": "9.9.9.9" })).toBe("9.9.9.9");
  });

  test("header_ignored_from_untrusted_peer", () => {
    const { key, untrusted } = resolver();
    expect(key({ "x-forwarded-for": "9.9.9.9" }, "203.0.113.7")).toBeNull();
    expect(untrusted()).toBe(1);
  });

  test("other_headers_ignored", () => {
    const { key } = resolver();
    const forged = {
      "x-real-ip": "9.9.9.9",
      forwarded: "for=9.9.9.9",
      "cf-connecting-ip": "9.9.9.9",
      "true-client-ip": "9.9.9.9",
      "x-client-ip": "9.9.9.9",
    };
    expect(key(forged)).toBeNull();
    expect(key({ ...forged, "x-forwarded-for": "8.8.8.8" })).toBe("8.8.8.8");
  });

  test("double_hop", () => {
    expect(resolver({ TRUSTED_PROXY_HOPS: 2 }).key({ "x-forwarded-for": "9.9.9.9, 10.0.0.5" })).toBe("9.9.9.9");
    expect(resolver({ TRUSTED_PROXY_HOPS: 1 }).key({ "x-forwarded-for": "9.9.9.9, 10.0.0.5" })).toBeNull();
  });

  test("all_trusted_is_null", () => {
    expect(resolver({ TRUSTED_PROXY_HOPS: 3 }).key({ "x-forwarded-for": "10.0.0.4, 10.0.0.5" })).toBeNull();
  });

  test.each(["unknown", "evil.example", "1.2.3.4%eth0", "999.1.1.1", "_hidden", "", " , "])(
    "garbage_is_null %s",
    (value) => {
      expect(resolver().key({ "x-forwarded-for": value })).toBeNull();
    },
  );

  test("ipv4_with_port", () => {
    expect(resolver().key({ "x-forwarded-for": "1.2.3.4:5678" })).toBe("1.2.3.4");
  });

  test("ipv6_entries", () => {
    const { key } = resolver();
    expect(key({ "x-forwarded-for": "[2001:db8:1:2::9]:443" })).toBe("2001:0db8:0001:0002::/64");
    expect(key({ "x-forwarded-for": "2001:db8:1:2::9" })).toBe("2001:0db8:0001:0002::/64");
    expect(key({ "x-forwarded-for": "::ffff:192.0.2.1" })).toBe("192.0.2.1");
  });

  test("repeated_header_lines_are_one_list", () => {
    const headers = new Headers();
    headers.append("x-forwarded-for", "1.1.1.1");
    headers.append("x-forwarded-for", "9.9.9.9");
    expect(resolver().key(headers)).toBe("9.9.9.9");
  });

  test("mapped_trusted_proxy_trusted", () => {
    const { key } = resolver();
    expect(key({ "x-forwarded-for": "9.9.9.9" }, "::ffff:10.0.0.5")).toBe("9.9.9.9");
    expect(key({ "x-forwarded-for": "9.9.9.9" }, "::ffff:a00:5")).toBe("9.9.9.9");
  });

  test("mapped_untrusted_not_trusted", () => {
    const { key, untrusted } = resolver();
    expect(key({ "x-forwarded-for": "8.8.8.8" }, "::ffff:9.9.9.9")).toBeNull();
    expect(key({ "x-forwarded-for": "8.8.8.8" }, "::ffff:909:909")).toBeNull();
    expect(untrusted()).toBe(2);
  });

  test("untrusted_private_peer_not_trusted", () => {
    // Only the configured CIDRs are trusted: no private-range table, no "trust all private ranges" shortcut.
    const { key, untrusted } = resolver({ TRUSTED_PROXY_CIDRS: ["192.168.1.0/24"] });
    expect(key({ "x-forwarded-for": "9.9.9.9" }, "10.0.0.2")).toBeNull();
    expect(key({ "x-forwarded-for": "9.9.9.9" }, "fd00::2")).toBeNull();
    expect(untrusted()).toBe(2);
    expect(key({ "x-forwarded-for": "9.9.9.9" }, "192.168.1.7")).toBe("9.9.9.9");
  });

  test("mapped_entries_match_like_v4", () => {
    // A mapped trusted proxy in the header is stepped over; a mapped client is the client, keyed as IPv4.
    const { key } = resolver({ TRUSTED_PROXY_HOPS: 2 });
    expect(key({ "x-forwarded-for": "9.9.9.9, ::ffff:10.0.0.5" })).toBe("9.9.9.9");
    expect(key({ "x-forwarded-for": "1.1.1.1, ::ffff:9.9.9.9" })).toBe("9.9.9.9");
  });

  test("mapped_forms_match_like_v4", () => {
    // Node's BlockList matches mapped forms against IPv4 rules itself; unmapV4 keeps that independent.
    const list = new BlockList();
    list.addSubnet("10.0.0.0", 8, "ipv4");
    expect(list.check("::ffff:10.0.0.2", "ipv6")).toBe(true);
    expect(list.check("::ffff:203.0.113.7", "ipv6")).toBe(false);
  });

  test("missing_peer_is_null", () => {
    expect(resolver().key({ "x-forwarded-for": "9.9.9.9" }, null)).toBeNull();
  });

  test("exception_is_null", () => {
    const { key } = resolver();
    const broken = Object.defineProperty(new Headers(), "get", {
      value: () => {
        throw new Error("boom");
      },
    });
    expect(key(broken)).toBeNull();
  });
});

describe("socket mode", () => {
  test("mapped_v4_socket", () => {
    const resolve = createClientIpResolver({ ...HEADER, TRUSTED_PROXY_MODE: "socket" }, () => undefined);
    const ip = resolve(new Headers(), "::ffff:192.0.2.1");
    expect(ip?.kind).toBe("v4");
    expect(ip?.rateKey()).toBe("192.0.2.1");
  });

  test.each(["127.0.0.1", "::ffff:127.0.0.1", "::1"])("local_socket_never_trusts_forwarded_claims %s", (peer) => {
    const { key, untrusted } = resolver({
      TRUSTED_PROXY_MODE: "socket",
      TRUSTED_PROXY_CIDRS: ["127.0.0.1/32", "::1/128"],
    });
    const direct = key({}, peer);
    expect(direct).not.toBeNull();
    for (const forged of ["198.51.100.1", "198.51.100.2", "198.51.100.3, 127.0.0.1", "invalid"]) {
      expect(key({ "x-forwarded-for": forged, "x-real-ip": forged, forwarded: `for=${forged}` }, peer)).toBe(direct);
    }
    expect(untrusted()).toBe(0);
  });

  test("socket_mode_ignores_headers", () => {
    const { key } = resolver({ TRUSTED_PROXY_MODE: "socket" });
    expect(key({ "x-forwarded-for": "9.9.9.9" }, "100.64.0.7")).toBe("100.64.0.7");
  });
});

describe("the edge's request id", () => {
  const ID = "0f8e2b9c-4d1a-4e6f-9a3b-7c5d1e2f3a4b";

  test("is taken only from the edge, and only as a random UUID", () => {
    const edgeId = createEdgeRequestId(HEADER);
    expect(edgeId(ID, EDGE)).toBe(ID);
    expect(edgeId(ID, "203.0.113.7")).toBeUndefined();
    expect(edgeId(ID, undefined)).toBeUndefined();
    expect(edgeId("web-1-2026-12-10", EDGE)).toBeUndefined();
    expect(edgeId(undefined, EDGE)).toBeUndefined();
  });

  test("is never taken in socket mode, where there is no edge", () => {
    expect(createEdgeRequestId({ ...HEADER, TRUSTED_PROXY_MODE: "socket" })(ID, EDGE)).toBeUndefined();
  });
});
