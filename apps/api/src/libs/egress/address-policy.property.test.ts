// Property tests: random addresses in random spellings against ranges computed here by plain arithmetic, so neither
// ipaddr.js nor the policy's own table is its own judge, and random requests that must never dial outside them.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import fc from "fast-check";
import { classifyAddress, isPublicHost } from "./index.ts";
import { atproto } from "./policies.ts";
import { type FakeServer, httpServer, loopbackDial } from "./remote.fake.ts";
import { createNetGuardWith } from "./request.ts";

type Expected = "public" | "private" | "loopback" | "reserved";
type Block = readonly [start: bigint, prefix: number, Expected];
const v4 = (a: number, b = 0, c = 0, d = 0): bigint => BigInt(((a << 24) | (b << 16) | (c << 8) | d) >>> 0);
/** An IPv6 block by its leading groups. */
const v6 = (...groups: number[]): bigint =>
  Array.from({ length: 8 }, (_, i) => BigInt(groups[i] ?? 0)).reduce((n, g) => (n << 16n) | g, 0n);

const V4_BLOCKS: readonly Block[] = [
  [v4(0), 8, "reserved"],
  [v4(10), 8, "private"],
  [v4(100, 64), 10, "reserved"],
  [v4(127), 8, "loopback"],
  [v4(169, 254), 16, "reserved"],
  [v4(172, 16), 12, "private"],
  [v4(192), 24, "reserved"],
  [v4(192, 0, 2), 24, "reserved"],
  [v4(192, 88, 99), 24, "reserved"],
  [v4(192, 168), 16, "private"],
  [v4(198, 18), 15, "reserved"],
  [v4(198, 51, 100), 24, "reserved"],
  [v4(203, 0, 113), 24, "reserved"],
  [v4(224), 4, "reserved"],
  [v4(240), 4, "reserved"],
];
const V6_BLOCKS: readonly Block[] = [
  [1n, 128, "loopback"],
  [v6(0xfc00), 7, "private"],
  [v6(0x2001), 23, "reserved"],
  [v6(0x2001, 0xdb8), 32, "reserved"],
  [v6(0x2002), 16, "reserved"],
  [v6(0x3fff), 20, "reserved"],
  [v6(0x2000), 3, "public"],
  [0n, 0, "reserved"],
];
const MAPPED = v6(0, 0, 0, 0, 0, 0xffff);
const NAT64 = v6(0x64, 0xff9b);
const LOW_32 = 0xffffffffn;

const find = (n: bigint, bits: number, blocks: readonly Block[]) =>
  blocks.find(([start, prefix]) => n >> BigInt(bits - prefix) === start >> BigInt(bits - prefix))?.[2];
const expected4 = (n: bigint): Expected => find(n, 32, V4_BLOCKS) ?? "public";
function expected6(n: bigint): Expected {
  if (n >> 32n === MAPPED >> 32n) return expected4(n & LOW_32);
  if (n >> 32n === NAT64 >> 32n) return expected4(n & LOW_32) === "public" ? "public" : "reserved";
  return find(n, 128, V6_BLOCKS) ?? "reserved";
}

/** An address inside, just before or just after a block, or anywhere. */
const near = (bits: number, blocks: readonly (readonly [bigint, number, ...unknown[]])[]) => {
  const max = (1n << BigInt(bits)) - 1n;
  const inBlock = fc.constantFrom(...blocks).chain(([start, prefix]) => {
    const size = 1n << BigInt(bits - prefix);
    const clamp = (n: bigint) => (n < 0n ? 0n : n > max ? max : n);
    return fc.oneof(
      fc.bigInt({ min: 0n, max: size - 1n }).map((offset) => start + offset),
      fc.constantFrom(start, start + size - 1n, clamp(start - 1n), clamp(start + size)),
    );
  });
  return fc.oneof({ weight: 4, arbitrary: inBlock }, { weight: 1, arbitrary: fc.bigInt({ min: 0n, max }) });
};
const ipv4 = near(32, V4_BLOCKS);
const ipv6 = fc.oneof(
  near(128, [...V6_BLOCKS, [v6(0x64, 0xff9b, 1), 48], [v6(0xfe80), 10], [v6(0xff00), 8], [0n, 96]]),
  fc.tuple(fc.constantFrom(MAPPED, NAT64, 0n), ipv4).map(([prefix, low]) => prefix | low),
);

const octets = (n: bigint): number[] => [24n, 16n, 8n, 0n].map((shift) => Number((n >> shift) & 255n));
const dotted = (n: bigint): string => octets(n).join(".");
const groupsOf = (n: bigint): number[] =>
  Array.from({ length: 8 }, (_, i) => Number((n >> BigInt(112 - i * 16)) & 0xffffn));

type Style = { pad: boolean; upper: boolean; tail: boolean; squeeze: number };
const style: fc.Arbitrary<Style> = fc.record({
  pad: fc.boolean(),
  upper: fc.boolean(),
  tail: fc.boolean(),
  squeeze: fc.integer({ min: 0, max: 8 }),
});
/** One valid spelling: padded, upper case, a dotted tail, `::` for the zeros at `squeeze`. */
function spell(n: bigint, { pad, upper, tail, squeeze }: Style): string {
  const groups = groupsOf(n).map((g) => g.toString(16).padStart(pad ? 4 : 1, "0"));
  const parts = tail ? [...groups.slice(0, 6), dotted(n & LOW_32)] : groups;
  const zeros = parts.slice(squeeze).findIndex((part) => !/^0+$/.test(part));
  const end = zeros === -1 ? parts.length : squeeze + zeros;
  const text = end > squeeze ? `${parts.slice(0, squeeze).join(":")}::${parts.slice(end).join(":")}` : parts.join(":");
  return upper ? text.toUpperCase() : text;
}

/** Spellings inet_aton takes that are no dotted quad: octal, hexadecimal, integer and short forms. */
function legacySpellings(n: bigint): string[] {
  const [a = 0, b = 0, c = 0, d = 0] = octets(n);
  return [
    [a, b, c, d].map((o) => `0${o.toString(8)}`).join("."),
    [a, b, c, d].map((o) => `0x${o.toString(16)}`).join("."),
    String(n),
    `0x${n.toString(16)}`,
    `${a}.${(b << 16) + (c << 8) + d}`,
    `${a}.${b}.${(c << 8) + d}`,
  ];
}

const RUNS = { numRuns: 5_000 };

describe("any address, any spelling", () => {
  test("IPv4 has the class of its range", () => {
    fc.assert(
      fc.property(ipv4, (n) => {
        expect(classifyAddress(dotted(n)), dotted(n)).toBe(expected4(n));
      }),
      RUNS,
    );
  });

  test("IPv6 has the class of its range, or none when no URL can hold the spelling", () => {
    fc.assert(
      fc.property(ipv6, style, (n, how) => {
        const text = spell(n, how);
        const dialable = URL.canParse(`http://[${text}]/`);
        if (!how.tail) expect(dialable, text).toBe(true);
        expect(classifyAddress(text), text).toBe(dialable ? expected6(n) : null);
      }),
      RUNS,
    );
  });

  test("an octal, hexadecimal, integer or short IPv4 form is no address and no public host", () => {
    fc.assert(
      fc.property(ipv4, (n) => {
        for (const spelling of legacySpellings(n)) {
          expect(classifyAddress(spelling), spelling).toBeNull();
          expect(isPublicHost(spelling), spelling).toBe(false);
        }
      }),
    );
  });

  test("an address with anything around it is no address, and a public host only in URL brackets", () => {
    const zone = fc.stringMatching(/^[a-z0-9.]{0,8}$/).map((id) => `%${id}`);
    const after = fc.oneof(zone, fc.constantFrom(".", "..", " ", "\t", "\n", "\0", "/8", ":80", "]", "%25eth0"));
    fc.assert(
      fc.property(
        fc.oneof(
          ipv4.map(dotted),
          ipv6.map((n) => spell(n, { pad: false, upper: false, tail: false, squeeze: 8 })),
        ),
        after,
        (address, junk) => {
          for (const text of [`${address}${junk}`, `[${address}${junk}]`, `[${address}`, `[[${address}]]`]) {
            expect(classifyAddress(text), JSON.stringify(text)).toBeNull();
            expect(isPublicHost(text), JSON.stringify(text)).toBe(false);
          }
          const bracketed = address.includes(":") && classifyAddress(address) === "public";
          expect(isPublicHost(`[${address}]`), address).toBe(bracketed);
        },
      ),
    );
  });

  test("text that is no address has no class", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 48, unit: "binary" }), (text) => {
        fc.pre(!/^[0-9a-f:.]+$/i.test(text));
        expect(classifyAddress(text), JSON.stringify(text)).toBeNull();
      }),
    );
  });
});

describe("any request", () => {
  let server: FakeServer;
  beforeAll(async () => {
    server = await httpServer((_req, res) => res.end("ok"));
  });
  afterAll(() => server.close());

  test("dials public addresses only, and none when one answer is not public", async () => {
    const address = fc.oneof(
      ipv4.map((n) => ({ text: dotted(n), cls: expected4(n) })),
      fc.tuple(ipv6, style).map(([n, how]) => ({ text: spell(n, { ...how, tail: false }), cls: expected6(n) })),
    );
    let reached = 0;
    let refused = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.array(address, { minLength: 1, maxLength: 3 }),
        fc.constantFrom("dns", "url"),
        async (answers, way) => {
          const [first] = answers;
          const literal = first?.text ?? "";
          const host = way === "dns" ? "files.example" : literal.includes(":") ? `[${literal}]` : literal;
          const dial = loopbackDial(server.port);
          const guard = createNetGuardWith(
            { internalHosts: [], allowLoopback: false, commit: "c" },
            { lookup: async () => answers.map(({ text }) => ({ address: text })), ...dial.hooks },
          );
          const given = way === "dns" ? answers : answers.slice(0, 1);
          // The server speaks no TLS, so a request that gets as far as dialling ends there.
          await guard.request(atproto, { url: `https://${host}/` }).catch(() => undefined);
          const allPublic = given.every(({ cls }) => cls === "public");
          expect(dial.dialled.length > 0, given.map(({ text }) => text).join(" ")).toBe(allPublic);
          if (allPublic) reached += 1;
          else refused += 1;
        },
      ),
      { numRuns: 400 },
    );
    expect(reached).toBeGreaterThan(0);
    expect(refused).toBeGreaterThan(0);
  });
});
