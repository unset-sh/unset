// Property tests for the PDS address a DID document names, and for our identifier syntax beside the official one.
// Sign-in is decided by comparing the PDS origin read here with the issuer's, so nothing but a bare https origin may
// come out.

import { expect, test } from "bun:test";
import { asNormalizedHandle } from "@atproto-labs/identity-resolver";
import { isAtprotoDid } from "@atproto/did";
import fc from "fast-check";
import { type Did, parseDid, parseHandle } from "../../domains/identity/index.ts";
import { isPublicHost } from "../egress/index.ts";
import { didDocument, identityOver, plcAnswering } from "./identity.fake.ts";

const DID = `did:plc:${"a".repeat(24)}` as Did;
/** The PDS of an account whose document names `endpoint`, or null when it has none we may use. */
const pdsAt = (endpoint: string): Promise<URL | null> =>
  identityOver({ fetch: plcAnswering(() => didDocument(DID, endpoint)) })
    .pdsOf(DID)
    .catch(() => null);

/** Pieces that matter to URL parsers, mixed with random text so the property runs on the dangerous space. */
const URL_FRAGMENTS = [
  "https://",
  "http://",
  "wss://",
  "//",
  "\\",
  "@",
  ":",
  ":443",
  ":8443",
  "/",
  "?",
  "#",
  ".",
  "%2f",
  "%40",
  "pds.example.com",
  "PDS.Example.COM",
  "[::1]",
  "127.0.0.1",
  "xn--e1a",
  "\t",
  "\n",
  " ",
];
const urlFragment = fc.oneof(fc.constantFrom(...URL_FRAGMENTS), fc.string({ unit: "grapheme", maxLength: 5 }));
const endpoint = fc.oneof(
  fc.array(urlFragment, { maxLength: 10 }).map((parts) => parts.join("")),
  fc.array(urlFragment, { maxLength: 8 }).map((parts) => `https://${parts.join("")}`),
  fc.webUrl({ withQueryParameters: true, withFragments: true }),
);

test("a PDS address is a bare https origin on the default port, as the document wrote it", async () => {
  await fc.assert(
    fc.asyncProperty(endpoint, async (raw) => {
      const pds = await pdsAt(raw);
      if (pds === null) return;
      expect(pds.href).toBe(`https://${pds.hostname}/`);
      expect(pds.origin).toBe(new URL(raw).origin);
    }),
    { numRuns: 5_000 },
  );
});

const RESERVED = /\.(alt|arpa|example|internal|invalid|local|localhost|onion|test)$/;

test("a public https origin is a PDS address, and nothing may follow it", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.domain().filter((host) => isPublicHost(host) && !RESERVED.test(host.toLowerCase())),
      async (host) => {
        const origin = `https://${host}`;
        expect((await pdsAt(origin))?.origin).toBe(new URL(origin).origin);
        for (const tail of ["/xrpc", "?a=1", "#x", ":8443"]) expect(await pdsAt(`${origin}${tail}`)).toBeNull();
      },
    ),
    { numRuns: 500 },
  );
});

// domains/identity/syntax.ts keeps its own parsers, since a domain imports no package; these hold them to the official ones.
const name = fc.oneof(
  fc.domain(),
  fc
    .array(fc.constantFrom("a", "Z", "9", "-", ".", "_", "com", "test", "local", " ", "é"), { maxLength: 8 })
    .map((parts) => parts.join("")),
);

test("a handle is one to us exactly when the official syntax says so and its name is not reserved", () => {
  fc.assert(
    fc.property(name, (raw) => {
      const lower = raw.toLowerCase();
      expect(parseHandle(raw) === lower).toBe(asNormalizedHandle(raw) !== undefined && !RESERVED.test(lower));
    }),
    { numRuns: 5_000 },
  );
});

test("a DID we accept is one the official resolver accepts", () => {
  const did = fc.oneof(
    name.map((host) => `did:web:${host}`),
    fc.string({ unit: fc.constantFrom(..."abz27189A:"), minLength: 22, maxLength: 26 }).map((id) => `did:plc:${id}`),
  );
  fc.assert(
    fc.property(did, (raw) => {
      if (parseDid(raw) !== null) expect(isAtprotoDid(raw)).toBe(true);
    }),
    { numRuns: 5_000 },
  );
});
