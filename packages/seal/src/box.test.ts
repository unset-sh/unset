// The `b1` box. The known answer was computed independently with Python's `cryptography` (X25519, HKDF, AESGCM).
import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { boxPrivateKey, boxPublicKey, MAX_BOX_PLAINTEXT, openSealed, sealTo } from "./box.ts";
import { sealContext } from "./context.ts";
import { SealError } from "./error.ts";

const RECIPIENT = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE";
const RECIPIENT_PUBLIC = "pOCSkrZRwni5dyxWn1-puxPZBrRqtoyd-dwrRAn4ogk";
const EPHEMERAL = "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI";
const KNOWN = "b1.zo060cy2M-x7cMF4FKXHbs0CloUFDTRHRboFhw5YfVk.AwMDAwMDAwMDAwMD.cdef7Yn084PqI0ujCrrlzNxuWVGjekxd";
const CONTEXT = sealContext("evidence.package.sealed", "1");

const codeOf = (call: () => unknown): string => {
  try {
    call();
    return "ok";
  } catch (error) {
    return error instanceof SealError ? error.code : String(error);
  }
};

describe("box", () => {
  test("known_answer", () => {
    const sealed = sealTo(
      boxPublicKey(RECIPIENT_PUBLIC),
      new TextEncoder().encode("evidence"),
      CONTEXT,
      boxPrivateKey(EPHEMERAL),
      Buffer.alloc(12, 3),
    );
    expect(sealed).toBe(KNOWN);
    expect(new TextDecoder().decode(openSealed(boxPrivateKey(RECIPIENT), KNOWN, CONTEXT))).toBe("evidence");
  });

  test("only_the_private_key_and_the_same_context_open_it", () => {
    const { publicKey, privateKey } = generateKeyPairSync("x25519");
    const sealed = sealTo(publicKey, Uint8Array.of(1, 2, 3), CONTEXT);
    expect([...openSealed(privateKey, sealed, CONTEXT)]).toEqual([1, 2, 3]);
    expect(codeOf(() => openSealed(generateKeyPairSync("x25519").privateKey, sealed, CONTEXT))).toBe(
      "seal.auth_failed",
    );
    expect(codeOf(() => openSealed(privateKey, sealed, sealContext("evidence.package.sealed", "2")))).toBe(
      "seal.auth_failed",
    );
    expect(sealTo(publicKey, Uint8Array.of(1), CONTEXT)).not.toBe(sealTo(publicKey, Uint8Array.of(1), CONTEXT));
  });

  test("malformed_or_oversized_boxes_are_refused", () => {
    const { publicKey, privateKey } = generateKeyPairSync("x25519");
    for (const bad of ["", "s1.a.b.c", "b1.a.b", "b1.!.AwMDAwMDAwMDAwMD.AA", KNOWN.replace("b1.", "b2.")]) {
      expect(codeOf(() => openSealed(privateKey, bad, CONTEXT))).toBe("seal.format");
    }
    expect(codeOf(() => sealTo(publicKey, new Uint8Array(MAX_BOX_PLAINTEXT + 1), CONTEXT))).toBe("seal.too_large");
    expect(codeOf(() => boxPublicKey("short"))).toBe("seal.format");
  });
});
