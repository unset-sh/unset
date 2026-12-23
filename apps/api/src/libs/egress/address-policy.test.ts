// The address policy as a caller meets it: a guarded request, real DNS answers from a server of ours, a real TLS
// server where the accepted ones land. `dialled` holds each address the guard was about to connect to.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { isPublicHost } from "./address-policy.ts";
import { dnsServer, type Query, type Reply } from "./dns.fake.ts";
import { atproto, internalPolicy, linkPage, plc, type Policy } from "./policies.ts";
import { type FakeServer, fakeResolver, httpsServer, loopbackDial, testCertificate } from "./remote.fake.ts";
import { createNetGuardWith, type GuardedRequest, type NetGuardHooks } from "./request.ts";
import { NetGuardError, resolveVettedWith } from "./resolve.ts";

const tls = testCertificate();
const PUBLIC = "93.184.215.14";
const PUBLIC_6 = "2606:2800:21f:cb07:6820:80da:af6b:8b2c";
/** Names the test certificate covers. */
const [START, NEXT] = ["https://bsky.social/", "https://files.example/"];

let server: FakeServer;
let dns: Awaited<ReturnType<typeof dnsServer>>;
let reply: (query: Query, before: number) => Reply = () => "NXDOMAIN";
let location: string | undefined;
beforeAll(async () => {
  server = await httpsServer(tls, (req, res) => {
    if (location !== undefined && req.headers.host === "bsky.social") res.writeHead(302, { location });
    res.end(req.headers.host);
  });
});
afterAll(async () => {
  await server.close();
});
// Its own server for each test: a question the one before gave up on is asked again late, and would count here.
beforeEach(async () => {
  reply = () => "NXDOMAIN";
  location = undefined;
  dns = await dnsServer((query, before) => reply(query, before));
});
afterEach(() => dns.close());

/** One guarded request: how it ended, and every address it dialled. */
async function ask(policy: Policy, request: GuardedRequest, hooks: NetGuardHooks = dns.seam) {
  const dial = loopbackDial(server.port);
  const guard = createNetGuardWith(
    { internalHosts: ["unset.ac"], allowLoopback: false, commit: "c".repeat(40), ca: tls.cert },
    { ...hooks, ...dial.hooks },
  );
  const outcome = await guard.request(policy, request).then(
    (response) => new TextDecoder().decode(response.body),
    (error: unknown) => (error instanceof NetGuardError ? error.code : String(error)),
  );
  return { outcome, dialled: dial.dialled };
}

const inUrl = (address: string) => `https://${address.includes(":") ? `[${address}]` : address}/`;

/** First and last of each range no public request may reach, and what an internal request makes of it. */
const NOT_PUBLIC: readonly (readonly [what: string, address: string, internal: "dialled" | "refused"])[] = [
  ["this network", "0.0.0.0", "refused"],
  ["this network", "0.255.255.255", "refused"],
  ["private 10/8", "10.0.0.1", "dialled"],
  ["shared (CGNAT)", "100.64.0.0", "refused"],
  ["shared (CGNAT)", "100.127.255.255", "refused"],
  ["loopback", "127.0.0.1", "dialled"],
  ["cloud metadata", "169.254.169.254", "refused"],
  ["private 172.16/12", "172.31.255.255", "dialled"],
  ["protocol assignments", "192.0.0.8", "refused"],
  ["TEST-NET-1", "192.0.2.1", "refused"],
  ["6to4 relay anycast", "192.88.99.1", "refused"],
  ["private 192.168/16", "192.168.0.1", "dialled"],
  ["benchmarking", "198.18.0.0", "refused"],
  ["benchmarking", "198.19.255.255", "refused"],
  ["TEST-NET-2", "198.51.100.1", "refused"],
  ["TEST-NET-3", "203.0.113.1", "refused"],
  ["multicast", "224.0.0.1", "refused"],
  ["future use", "240.0.0.1", "refused"],
  ["limited broadcast", "255.255.255.255", "refused"],
  ["unspecified", "::", "refused"],
  ["loopback", "::1", "dialled"],
  ["mapped loopback", "::ffff:7f00:1", "dialled"],
  ["mapped private", "::ffff:a00:1", "dialled"],
  ["mapped metadata", "::ffff:a9fe:a9fe", "refused"],
  ["compatible private", "::a00:1", "refused"],
  ["compatible public", "::808:808", "refused"],
  ["translated (SIIT)", "::ffff:0:808:808", "refused"],
  ["NAT64 of loopback", "64:ff9b::7f00:1", "refused"],
  ["NAT64 of private", "64:ff9b::a00:1", "refused"],
  ["NAT64 of metadata", "64:ff9b::a9fe:a9fe", "refused"],
  ["local NAT64", "64:ff9b:1::808:808", "refused"],
  ["discard-only", "100::1", "refused"],
  ["dummy prefix (RFC 9780)", "100:0:0:1::1", "refused"],
  ["outside global unicast", "4000::1", "refused"],
  ["Teredo", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "refused"],
  ["benchmarking", "2001:2::1", "refused"],
  ["ORCHID", "2001:10::1", "refused"],
  ["documentation", "2001:db8::1", "refused"],
  ["6to4 of private", "2002:a00:1::1", "refused"],
  ["6to4 of public", "2002:808:808::1", "refused"],
  ["documentation (RFC 9637)", "3fff::1", "refused"],
  ["segment routing", "5f00::1", "refused"],
  ["unique local", "fc00::1", "dialled"],
  ["unique local", "fdff::1", "dialled"],
  ["link-local", "fe80::1", "refused"],
  ["site-local", "fec0::1", "refused"],
  ["multicast", "ff02::1", "refused"],
];

describe("a public request", () => {
  test.each(NOT_PUBLIC)("never dials %s %s: not from DNS, a URL or a redirect", async (_what, address) => {
    const refused = { outcome: "egress.private_address", dialled: [] as string[] };
    reply = ({ name }) => (name === "bsky.social" ? [PUBLIC] : [address]);
    expect(await ask(atproto, { url: NEXT })).toEqual(refused);
    expect(await ask(atproto, { url: inUrl(address) })).toEqual(refused);
    location = inUrl(address);
    expect(await ask(linkPage, { url: START, redirects: 1 })).toEqual({ ...refused, dialled: [PUBLIC] });
    location = NEXT;
    expect(await ask(linkPage, { url: START, redirects: 1 })).toEqual({ ...refused, dialled: [PUBLIC] });
  });

  test.each([
    "1.0.0.0",
    "100.63.255.255",
    "100.128.0.0",
    "172.15.255.255",
    "172.32.0.0",
    "198.20.0.0",
    "223.255.255.255",
    "::ffff:8.8.8.8",
    "64:ff9b::808:808",
    "2001:200::1",
    "2606:4700:4700::1111",
    "3fff:1000::1",
  ])("dials %s when DNS answers it", async (address) => {
    reply = () => [address];
    expect(await ask(atproto, { url: NEXT })).toEqual({ outcome: "files.example", dialled: [address] });
  });

  test.each([
    "https://0177.0.0.1/",
    "https://0x7f.0.0.1/",
    "https://2130706433/",
    "https://127.1/",
    "https://127.0.0.1./",
    "https://\uff11\uff12\uff17.0.0.1/",
    "https://127\u30020\u30020\u30021/",
    "https://[0:0:0:0:0:FFFF:127.0.0.1]/",
    "https://[::127.0.0.1]/",
  ])("reads %s as the loopback address it is", async (url) => {
    expect(await ask(atproto, { url })).toEqual({ outcome: "egress.private_address", dialled: [] });
    expect(dns.queries).toEqual([]);
  });

  test.each([
    ["https://files.example../", "egress.host_not_allowed"],
    ["https://files..example/", "egress.host_not_allowed"],
    ["https://.example/", "egress.host_not_allowed"],
    ["https://./", "egress.host_not_allowed"],
    ["https://1.1.1.1../", "egress.host_not_allowed"],
    [`https://${"a.".repeat(126)}ab/`, "egress.host_not_allowed"],
    ["https://[fe80::1%25eth0]/", "egress.scheme"],
    ["https://[2606:4700::1%25eth0]/", "egress.scheme"],
    ["https://[1.1.1.1]/", "egress.scheme"],
    ["https://999.1.1.1/", "egress.scheme"],
    ["https://files.example%00/", "egress.scheme"],
  ])("asks DNS nothing for the malformed %s, reached directly or by a redirect", async (url, code) => {
    reply = () => [PUBLIC];
    expect(await ask(atproto, { url })).toEqual({ outcome: code, dialled: [] });
    expect(dns.queries).toEqual([]);
    location = url;
    const redirected = await ask(linkPage, { url: START, redirects: 1 });
    expect(redirected.dialled).toEqual([PUBLIC]);
    expect(redirected.outcome).toMatch(/^egress\.(host_not_allowed|redirect)$/);
  });

  test.each(["pds", "home.arpa", "x.home.arpa", "x.internal", "x.local.", "x.onion", "x.lan", "localhost"])(
    "asks DNS nothing for the internal name %s",
    async (name) => {
      reply = () => [PUBLIC];
      expect(await ask(atproto, { url: `https://${name}/` })).toEqual({ outcome: "egress.internal_name", dialled: [] });
      expect(dns.queries).toEqual([]);
    },
  );

  test("takes one root dot, capitals and an international name as the same host", async () => {
    reply = () => [PUBLIC];
    expect(await ask(atproto, { url: "https://FILES.example./" })).toEqual({
      outcome: "files.example",
      dialled: [PUBLIC],
    });
    await ask(atproto, { url: "https://b\u00fccher.example/" });
    expect([...new Set(dns.queries.map((q) => q.name))]).toEqual(["files.example", "xn--bcher-kva.example"]);
  });

  test("takes a label of 63 characters and refuses one of 64, in a URL, a bare host and the public-host check", async () => {
    reply = () => [PUBLIC];
    const [longest, tooLong] = [`${"a".repeat(63)}.example`, `${"a".repeat(64)}.example`];
    expect(isPublicHost(longest)).toBe(true);
    expect(await resolveVettedWith(longest, { allow: "public" }, dns.seam)).toEqual([PUBLIC]);
    expect((await ask(atproto, { url: `https://${longest}/` })).dialled).toEqual([PUBLIC]);
    dns.queries.length = 0;
    expect(isPublicHost(tooLong)).toBe(false);
    expect(isPublicHost(`x.${"a".repeat(64)}`)).toBe(false);
    const refused = resolveVettedWith(tooLong, { allow: "public" }, dns.seam);
    expect(await refused.catch((error: unknown) => (error as NetGuardError).code)).toBe("egress.dns_failed");
    expect(await ask(atproto, { url: `https://${tooLong}/` })).toEqual({
      outcome: "egress.host_not_allowed",
      dialled: [],
    });
    expect(dns.queries).toEqual([]);
  });

  test("keeps a fixed policy to its exact host", async () => {
    reply = () => [PUBLIC];
    expect((await ask(plc, { url: "https://plc.directory./" })).outcome).toBe("plc.directory");
    expect((await ask(plc, { url: "https://plc.directory../" })).outcome).toBe("egress.host_not_allowed");
    expect((await ask(plc, { url: "https://x.plc.directory/" })).outcome).toBe("egress.host_not_allowed");
  });
});

describe("an internal request", () => {
  // Internal names come from the system resolver, /etc/hosts included, so its answer is a stub here.
  test.each(NOT_PUBLIC)("to %s %s is as listed", async (_what, address, internal) => {
    const policy = internalPolicy("service", ["https://files.example"]);
    const { lookup } = fakeResolver({ "files.example": [address] });
    expect(await ask(policy, { url: NEXT }, { lookup })).toEqual(
      internal === "dialled"
        ? { outcome: "files.example", dialled: [address] }
        : { outcome: "egress.private_address", dialled: [] },
    );
  });

  test.each([PUBLIC, PUBLIC_6, "::ffff:8.8.8.8", "64:ff9b::808:808"])("never dials the public %s", async (address) => {
    const policy = internalPolicy("service", ["https://files.example"]);
    const { lookup } = fakeResolver({ "files.example": [address] });
    expect(await ask(policy, { url: NEXT }, { lookup })).toEqual({ outcome: "egress.private_address", dialled: [] });
  });
});

describe("DNS answers", () => {
  test("the address checked is the address dialled, whatever DNS says next", async () => {
    reply = ({ family }, before) => (family === "AAAA" ? [] : before === 0 ? [PUBLIC] : ["127.0.0.1"]);
    expect(await ask(atproto, { url: NEXT })).toEqual({ outcome: "files.example", dialled: [PUBLIC] });
    expect(dns.queries).toHaveLength(2); // one question for each family
    expect(await ask(atproto, { url: NEXT })).toEqual({ outcome: "egress.private_address", dialled: [] });
  });

  test.each([
    ["in one family", [PUBLIC, "10.0.0.1"]],
    ["in the other family", [PUBLIC, "fd00::1"]],
    ["last of many", [...Array.from({ length: 20 }, (_, i) => `93.184.215.${i + 1}`), "169.254.169.254"]],
    ["behind an alias", { cname: "inside.example", addresses: ["10.0.0.1"] }],
  ] as const)("one internal address %s refuses the lot", async (_where, answer) => {
    reply = () => answer;
    expect(await ask(atproto, { url: NEXT })).toEqual({ outcome: "egress.private_address", dialled: [] });
  });

  describe.each([
    ["A", PUBLIC_6, "fd00::1"],
    ["AAAA", PUBLIC, "10.0.0.1"],
  ] as const)("when the %s question goes unanswered", (failing, address, internal) => {
    const replies = (failure: Reply, answer: Reply) => (query: Query) => (query.family === failing ? failure : answer);

    test.each(["SERVFAIL", "REFUSED", "NOTIMP", "FORMERR"] as const)(
      "%s: the other family is dialled",
      async (failure) => {
        reply = replies(failure, [PUBLIC, PUBLIC_6]);
        expect(await ask(atproto, { url: NEXT })).toEqual({ outcome: "files.example", dialled: [address] });
      },
    );

    test("silence costs half the time for DNS, and the request still ends well", async () => {
      reply = replies("silent", [PUBLIC, PUBLIC_6]);
      const started = performance.now();
      expect(await ask(atproto, { url: NEXT, timeoutMs: 1_000 })).toEqual({
        outcome: "files.example",
        dialled: [address],
      });
      expect(performance.now() - started).toBeLessThan(900);
    });

    test.each(["SERVFAIL", "silent"] as const)(
      "%s: an internal address of the other refuses the lot",
      async (failure) => {
        reply = replies(failure, [PUBLIC, PUBLIC_6, internal]);
        expect(await ask(atproto, { url: NEXT, timeoutMs: 1_000 })).toEqual({
          outcome: "egress.private_address",
          dialled: [],
        });
      },
    );

    test("a slow answer is waited for, and an internal address in it refuses the lot", async () => {
      const late = failing === "A" ? "10.0.0.1" : "fd00::1";
      reply = replies({ afterMs: 150, addresses: [late] }, [PUBLIC, PUBLIC_6]);
      // Half of it is for DNS: enough for 150 ms on a loaded machine too.
      expect(await ask(atproto, { url: NEXT, timeoutMs: 4_000 })).toEqual({
        outcome: "egress.private_address",
        dialled: [],
      });
    });

    test("a garbled answer is no missing answer: refused", async () => {
      reply = replies("garbled", [PUBLIC, PUBLIC_6]);
      expect(await ask(atproto, { url: NEXT })).toEqual({ outcome: "egress.dns_failed", dialled: [] });
    });

    test("no such name in the other family: refused", async () => {
      reply = replies("SERVFAIL", []);
      expect(await ask(atproto, { url: NEXT })).toEqual({ outcome: "egress.dns_failed", dialled: [] });
    });

    test("a caller that leaves gets nothing, though the other family had answered", async () => {
      const left = new AbortController();
      reply = replies("silent", [PUBLIC, PUBLIC_6]);
      setTimeout(() => left.abort(), 100);
      expect(await ask(atproto, { url: NEXT, timeoutMs: 1_000, signal: left.signal })).toEqual({
        outcome: "egress.timeout",
        dialled: [],
      });
    });
  });

  test("a failure of both families refuses", async () => {
    reply = () => "SERVFAIL";
    expect(await ask(atproto, { url: NEXT })).toEqual({ outcome: "egress.dns_failed", dialled: [] });
    reply = ({ family }) => (family === "A" ? "SERVFAIL" : "silent");
    const { outcome, dialled } = await ask(atproto, { url: NEXT, timeoutMs: 400 });
    expect(outcome).toMatch(/^egress\.(dns_failed|dns_timeout|timeout)$/);
    expect(dialled).toEqual([]);
  });

  test("a family that answers the second question only is still used", async () => {
    reply = ({ family }, before) => (family === "A" ? "SERVFAIL" : before === 0 ? "silent" : [PUBLIC_6]);
    // It is asked again after a quarter of this, so the answer has over a second on a loaded machine too.
    expect(await ask(atproto, { url: NEXT, timeoutMs: 6_000 })).toEqual({
      outcome: "files.example",
      dialled: [PUBLIC_6],
    });
  });

  test("a name with addresses of one family is reached, a name with none is told apart", async () => {
    reply = () => [PUBLIC_6];
    expect(await ask(atproto, { url: NEXT })).toEqual({ outcome: "files.example", dialled: [PUBLIC_6] });
    reply = () => [];
    expect((await ask(atproto, { url: NEXT })).outcome).toBe("egress.dns_no_record");
    reply = () => "NXDOMAIN";
    expect((await ask(atproto, { url: NEXT })).outcome).toBe("egress.dns_no_record");
  });

  test("an answer the URL parser cannot read is refused, so the name is never dialled in its place", async () => {
    // Bun 1.5.0 refuses this valid spelling, and setting it as a URL's host would silently keep the name.
    const { lookup } = fakeResolver({ "files.example": ["2606:4700::1:2:8.8.8.8"] });
    expect(await ask(atproto, { url: NEXT }, { lookup })).toEqual({ outcome: "egress.dns_failed", dialled: [] });
  });

  test("a caller that leaves ends the question, and it is not asked again", async () => {
    const left = new AbortController();
    reply = () => {
      if (dns.queries.length === 2) left.abort();
      return "silent";
    };
    const { outcome, dialled } = await ask(atproto, { url: NEXT, timeoutMs: 400, signal: left.signal });
    expect({ outcome, dialled }).toEqual({ outcome: "egress.timeout", dialled: [] });
    await Bun.sleep(400); // c-ares would ask again after half the time limit
    expect(dns.queries).toHaveLength(2);
  });

  test("silent DNS ends at the request's own deadline", async () => {
    reply = () => "silent";
    const started = performance.now();
    const { outcome, dialled } = await ask(atproto, { url: NEXT, timeoutMs: 300 });
    expect(outcome).toMatch(/^egress\.(dns_)?timeout$/);
    expect(dialled).toEqual([]);
    expect(performance.now() - started).toBeLessThan(1_500);
  });
});
