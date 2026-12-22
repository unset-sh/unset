// The client address value: it never prints, and IPv6 clients key by /64.
import { readdirSync, readFileSync } from "node:fs";
import { inspect } from "node:util";
import { describe, expect, test } from "vitest";
import { ClientIp } from "./client-ip.ts";

describe("ClientIp", () => {
  test("not_printable", () => {
    const ip = ClientIp.parse("192.0.2.1");
    expect(String(ip)).toBe("[ip]");
    // eslint-disable-next-line @typescript-eslint/restrict-template-expressions -- a template is one way an address could leak
    expect(`${ip}`).toBe("[ip]");
    expect(JSON.stringify({ ip })).toBe('{"ip":"[ip]"}');
    expect(inspect(ip)).toBe("[ip]");
    expect(inspect({ ip })).not.toContain("192.0.2.1");
  });

  test("ipv6_rate_key_is_64", () => {
    const a = ClientIp.parse("2001:db8:1:2:3:4:5:6");
    const b = ClientIp.parse("2001:db8:1:2:ffff::1");
    expect(a?.kind).toBe("v6");
    expect(a?.rateKey()).toBe("2001:0db8:0001:0002::/64");
    expect(b?.rateKey()).toBe(a?.rateKey());
    expect(ClientIp.parse("2001:db8:1:3::1")?.rateKey()).not.toBe(a?.rateKey());
    expect(ClientIp.parse("::1")?.rateKey()).toBe("0000:0000:0000:0000::/64");
  });

  test("evidence_address_is_the_whole_address", () => {
    expect(ClientIp.parse("2001:db8:1:2::1")?.evidenceAddress()).toBe("2001:db8:1:2::1");
    expect(ClientIp.parse("::ffff:192.0.2.1")?.evidenceAddress()).toBe("192.0.2.1");
  });

  test("a_sign_in_record_keeps_the_ipv4_address_or_the_ipv6_64_as_an_address", () => {
    expect(ClientIp.parse("192.0.2.1")?.signInAddress()).toBe("192.0.2.1");
    expect(ClientIp.parse("2001:db8:1:2:3:4:5:6")?.signInAddress()).toBe("2001:0db8:0001:0002::");
  });

  test("ipv4_rate_key_is_the_address", () => {
    expect(ClientIp.parse("192.0.2.1")?.rateKey()).toBe("192.0.2.1");
    expect(ClientIp.parse("::ffff:192.0.2.1")?.kind).toBe("v4");
    expect(ClientIp.parse("::FFFF:192.0.2.1")?.rateKey()).toBe("192.0.2.1");
    expect(ClientIp.parse("::ffff:c000:201")?.rateKey()).toBe("192.0.2.1");
  });

  test.each(["unknown", "evil.example", "1.2.3.4%eth0", "fe80::1%eth0", "999.1.1.1", "01.2.3.4", "", " 1.2.3.4"])(
    "not_an_address_%s",
    (text) => {
      expect(ClientIp.parse(text)).toBeNull();
    },
  );

  test("node_net_imports_exact", () => {
    // The kit takes only these names from node:net, all of which open no socket, so
    // a later createConnection or Socket fails here. Named imports only: no namespace, default or require.
    const allowed = new Set(["BlockList", "isIPv4", "isIPv6"]);
    const dir = new URL(".", import.meta.url);
    const sources = readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
    /** The names a source takes from node:net; `other` for each mention that is not a plain named import. */
    const taken = (source: string) => {
      const uses = source.match(/["']node:net["']|["']net["']/g) ?? [];
      const named = [...source.matchAll(/^import \{([^}]*)\} from "node:net";/gm)];
      return [
        ...named.flatMap((m) => (m[1] ?? "").split(",").map((n) => n.trim())),
        ...Array.from({ length: uses.length - named.length }, () => "other"),
      ];
    };
    const names = sources.flatMap((file) => taken(readFileSync(new URL(file, dir), "utf8")));
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((n) => !allowed.has(n))).toEqual([]);
    expect(taken('import { isIPv4, Socket } from "node:net";').filter((n) => !allowed.has(n))).toEqual(["Socket"]);
    for (const planted of ['import * as net from "node:net";', 'const net = require("net");'])
      expect(taken(planted)).toEqual(["other"]);
  });
});
