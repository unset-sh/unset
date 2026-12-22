// No string that is not a did:plc or a hostname-only did:web may pass as a DID, and every did:plc does.

import { expect, test } from "bun:test";
import fc from "fast-check";
import { parseDid } from "./syntax.ts";

const DID_FRAGMENTS = ["did:", "plc:", "web:", "did:plc:", "did:web:", "a", "z", "2", "7", "8", ".", ":", "%3A", "/"];
const didCandidate = fc.oneof(
  fc
    .array(fc.oneof(fc.constantFrom(...DID_FRAGMENTS), fc.string({ maxLength: 4 })), { maxLength: 12 })
    .map((p) => p.join("")),
  fc
    .string({ unit: fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz234567"), minLength: 20, maxLength: 28 })
    .map((s) => `did:plc:${s}`),
  fc.domain().map((host) => `did:web:${host}`),
);

test("fuzz_parse_did_accepts_only_plc_or_hostname_web", () => {
  fc.assert(
    fc.property(didCandidate, (raw) => {
      const did = parseDid(raw);
      if (did === null) return;
      expect<unknown>(did).toBe(raw);
      expect(/^did:plc:[a-z2-7]{24}$/.test(did) || /^did:web:[a-z0-9.-]+$/.test(did), did).toBe(true);
    }),
    { numRuns: 10_000 },
  );
});

test("fuzz_parse_did_accepts_every_plc", () => {
  const plc = fc.string({ unit: fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz234567"), minLength: 24, maxLength: 24 });
  fc.assert(
    fc.property(plc, (id) => {
      expect<unknown>(parseDid(`did:plc:${id}`)).toBe(`did:plc:${id}`);
    }),
  );
});
