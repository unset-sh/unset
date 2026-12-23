// Which attestation statements reach the passkey plugin: none, and the credential's own signature.
import { expect, test } from "bun:test";
import { isoBase64URL, isoCBOR } from "@simplewebauthn/server/helpers";
import { ATTESTATION_BYTES, bearsNoCertificate } from "./attestation.ts";

const bytes = (...values: number[]) => Uint8Array.from(values);
const encoded = (value: unknown) => isoBase64URL.fromBuffer(isoCBOR.encode(value as never));
const attestation = (fmt: unknown, attStmt: unknown) =>
  encoded(
    new Map([
      ["fmt", fmt],
      ["attStmt", attStmt],
      ["authData", bytes(1)],
    ]),
  );
const answer = (attestationObject: unknown) => ({ response: { attestationObject } });
const self: [string, unknown][] = [
  ["alg", -7],
  ["sig", bytes(1)],
];

test.each([
  ["none", attestation("none", new Map())],
  ["packed, signed by the credential's own key", attestation("packed", new Map(self))],
])("%s passes", (_what, value) => {
  expect(bearsNoCertificate(answer(value))).toBe(true);
});

const certificates: [string, unknown] = ["x5c", [bytes(1)]];
test.each<[string, unknown]>([
  ["none with a statement", attestation("none", new Map([certificates]))],
  ["packed with certificates", attestation("packed", new Map([...self, certificates]))],
  ["packed with an empty certificate list", attestation("packed", new Map([...self, ["x5c", []]]))],
  ["packed with a member it does not have", attestation("packed", new Map([...self, ["ecdaaKeyId", bytes(1)]]))],
  ["packed without a signature", attestation("packed", new Map([["alg", -7]]))],
  [
    "packed with a signature that is no bytes",
    attestation(
      "packed",
      new Map<string, unknown>([
        ["alg", -7],
        ["sig", "x"],
      ]),
    ),
  ],
  ["a statement that is no map", attestation("packed", [])],
  ["another format", attestation("android-key", new Map())],
  ["a format that is no text", attestation(["none"], new Map())],
  ["no map", encoded([1])],
  ["no CBOR", isoBase64URL.fromBuffer(bytes(0xff))],
  ["nothing", ""],
  ["a list", [attestation("none", new Map())]],
])("%s is refused", (_what, value) => {
  expect(bearsNoCertificate(answer(value))).toBe(false);
});

test.each<[string, Record<string, unknown>]>([
  ["no response", {}],
  ["a response that is null", { response: null }],
  ["a response without an attestation", { response: {} }],
])("%s is refused", (_what, value) => {
  expect(bearsNoCertificate(value)).toBe(false);
});

test("a larger one is refused before it is decoded, and the deepest that fits is refused too", () => {
  const padded = (length: number) =>
    encoded(
      new Map<string, unknown>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", new Uint8Array(length)],
      ]),
    );
  expect(bearsNoCertificate(answer(padded(ATTESTATION_BYTES - 64)))).toBe(true);
  expect(bearsNoCertificate(answer(padded(ATTESTATION_BYTES)))).toBe(false);
  // 0x81 opens a list of one: each byte is one level.
  const nested = new Uint8Array(ATTESTATION_BYTES).fill(0x81);
  expect(() => isoCBOR.decodeFirst(nested)).toThrow("array is not supported or well formed");
  expect(bearsNoCertificate(answer(isoBase64URL.fromBuffer(nested)))).toBe(false);
});
