// JWE sealing: the header jose writes, context binding, the old `s1` read, resealing and the column prefix. The known
// answer was opened independently with Python's `cryptography` AESGCM over the protected header as additional data.
import { describe, expect, test } from "bun:test";
import { CompactEncrypt } from "jose";
import { sealContext } from "./context.ts";
import { SealError } from "./error.ts";
import { createJweSealer, jweKid, jweUnder } from "./jwe.ts";
import { type Keyring, parseKeyring } from "./keyring.ts";
import { createSealer } from "./sealer.ts";

const key = (fill: number): string => Buffer.alloc(32, fill).toString("base64");
const keyring = (active: string, keys: Record<string, string>): Keyring =>
  parseKeyring(JSON.stringify({ active, keys })) as Keyring;
const K1 = keyring("k1", { k1: key(1) });
const A1 = sealContext("app.oauth_sessions.token_set", "1");
const MIB = 1024 * 1024;
const KNOWN =
  "eyJhbGciOiJkaXIiLCJlbmMiOiJBMjU2R0NNIiwia2lkIjoiazEiLCJjdHgiOiJ3NDR3SWdxdEJRVjF5cVN0ZkRzTS14THVBZ21OU1BsVWZoVTNjUU1GSE53In0..CQkJCQkJCQkJCQkJ.r2FIuaAQZ68MIy89.rWgoOGqkgqE_CuO1GK7ysA";

const codeOf = (call: Promise<unknown>): Promise<string> =>
  call.then(
    () => "ok",
    (error: unknown) => (error instanceof SealError ? error.code : String(error)),
  );
const headerOf = (sealed: string): unknown =>
  JSON.parse(Buffer.from(sealed.split(".")[0] ?? "", "base64url").toString());

describe("jwe seal", () => {
  test("roundtrip", async () => {
    const sealer = createJweSealer(K1);
    for (const size of [0, 1, MIB]) {
      const plaintext = new Uint8Array(size).fill(7);
      expect(Buffer.from(await sealer.unseal(await sealer.seal(plaintext, A1), A1)).equals(plaintext)).toBe(true);
    }
    expect(await sealer.unsealJson(await sealer.sealJson({ access: "t", n: 1 }, A1), A1)).toEqual({
      access: "t",
      n: 1,
    });
  });

  test("the known answer opens", async () => {
    expect(Buffer.from(await createJweSealer(K1).unseal(KNOWN, A1)).toString()).toBe("known answer");
  });

  test("a value is a compact JWE, dir and A256GCM, with kid and context hash in its protected header", async () => {
    const sealed = await createJweSealer(K1).seal(Buffer.from("x"), A1);
    const parts = sealed.split(".");
    expect(parts).toHaveLength(5);
    expect(parts[1]).toBe("");
    expect(headerOf(sealed)).toEqual({
      alg: "dir",
      enc: "A256GCM",
      kid: "k1",
      ctx: new Bun.CryptoHasher("sha256").update(A1).digest("base64url"),
    });
    expect(sealed).not.toContain(Buffer.from(A1).toString("base64url"));
  });

  test("a fresh IV each time", async () => {
    const sealer = createJweSealer(K1);
    const [a, b] = [await sealer.seal(Buffer.from("same"), A1), await sealer.seal(Buffer.from("same"), A1)];
    expect(a.split(".")[2]).not.toBe(b.split(".")[2]);
  });

  test("bound to its column and row", async () => {
    const sealer = createJweSealer(K1);
    const sealed = await sealer.seal(Buffer.from("token"), A1);
    expect(await codeOf(sealer.unseal(sealed, sealContext("app.oauth_sessions.token_set", "2")))).toBe(
      "seal.auth_failed",
    );
    expect(await codeOf(sealer.unseal(sealed, sealContext("app.oauth_sessions.dpop_key", "1")))).toBe(
      "seal.auth_failed",
    );
  });

  test("a changed header, ciphertext or tag, an unknown kid or another algorithm is refused", async () => {
    const sealer = createJweSealer(K1);
    const sealed = await sealer.seal(Buffer.from("token"), A1);
    const [header, , iv, ciphertext, tag] = sealed.split(".") as [string, string, string, string, string];
    const flip = (part: string) => `${part.slice(0, -2)}${part.endsWith("AA") ? "BB" : "AA"}`;
    expect(await codeOf(sealer.unseal(`${header}..${iv}.${flip(ciphertext)}.${tag}`, A1))).toBe("seal.auth_failed");
    expect(await codeOf(sealer.unseal(`${header}..${iv}.${ciphertext}.${flip(tag)}`, A1))).toBe("seal.auth_failed");
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const ctx = (headerOf(sealed) as { ctx: string }).ctx;
    const reheaded = (value: object) => `${encode(value)}..${iv}.${ciphertext}.${tag}`;
    expect(await codeOf(sealer.unseal(reheaded({ alg: "dir", enc: "A256GCM", kid: "k1", ctx, x: 1 }), A1))).toBe(
      "seal.format",
    );
    expect(await codeOf(sealer.unseal(reheaded({ enc: "A256GCM", kid: "k1", alg: "dir", ctx }), A1))).toBe(
      "seal.auth_failed",
    );
    expect(await codeOf(sealer.unseal(reheaded({ alg: "dir", enc: "A256GCM", kid: "k9", ctx }), A1))).toBe(
      "seal.unknown_kid",
    );
    const other = await new CompactEncrypt(Buffer.from("x"))
      .setProtectedHeader({ alg: "dir", enc: "A128GCM", kid: "k1", ctx })
      .encrypt(Buffer.alloc(16, 1));
    expect(await codeOf(sealer.unseal(other, A1))).toBe("seal.format");
    for (const bad of ["", "a.b.c.d.e", `${header}.x.${iv}.${ciphertext}.${tag}`, "s1.k1.a.b.c.d"]) {
      expect(await codeOf(sealer.unseal(bad, A1)), bad).not.toBe("ok");
    }
  });

  test("too large to seal or to open", async () => {
    const sealer = createJweSealer(K1);
    expect(await codeOf(sealer.seal(new Uint8Array(MIB + 1), A1))).toBe("seal.too_large");
    expect(await codeOf(sealer.unseal("a".repeat(2 * MIB), A1))).toBe("seal.too_large");
  });

  test("an s1 value still opens, and resealing makes it a JWE under the active key", async () => {
    const s1 = createSealer(keyring("old", { old: key(1) })).seal(Buffer.from("kept"), A1);
    const sealer = createJweSealer(keyring("new", { old: key(1), new: key(2) }));
    expect(Buffer.from(await sealer.unseal(s1, A1)).toString()).toBe("kept");
    const resealed = await sealer.reseal(s1, A1);
    expect(jweKid(resealed)).toBe("new");
    expect(Buffer.from(await createJweSealer(keyring("new", { new: key(2) })).unseal(resealed, A1)).toString()).toBe(
      "kept",
    );
  });

  test("resealing moves a JWE to the active key and leaves one already there alone", async () => {
    const old = await createJweSealer(keyring("a", { a: key(1) })).seal(Buffer.from("v"), A1);
    const sealer = createJweSealer(keyring("b", { a: key(1), b: key(2) }));
    const moved = await sealer.reseal(old, A1);
    expect(jweKid(moved)).toBe("b");
    expect(await sealer.reseal(moved, A1)).toBe(moved);
    expect(await codeOf(sealer.reseal(old, sealContext("app.oauth_sessions.token_set", "2")))).toBe("seal.auth_failed");
  });

  test("the per-kid count", async () => {
    const sealer = createJweSealer(K1);
    await sealer.seal(Buffer.from("a"), A1);
    await sealer.sealJson(1, A1);
    expect(sealer.countByKid()).toEqual(new Map([["k1", 2]]));
  });

  test("every value under a kid starts with jweUnder(kid), and no value under a longer kid does", async () => {
    for (const kid of ["a", "ab", "abc", "abcd", "k1", "z".repeat(16)]) {
      const sealed = await createJweSealer(keyring(kid, { [kid]: key(3) })).seal(Buffer.from("x"), A1);
      expect(sealed.startsWith(jweUnder(kid)), kid).toBe(true);
      expect(sealed.startsWith(jweUnder(kid.slice(0, -1) || "q")), kid).toBe(false);
      expect(jweKid(sealed)).toBe(kid);
    }
    expect(() => jweUnder("Bad")).toThrow(SealError);
  });

  test("named by its key, a keyring that lacks the key says so, although it has another under the same name", async () => {
    const sealed = await createJweSealer(K1.namedByKey()).seal(Buffer.from("x"), A1);
    const wrong = keyring("k1", { k1: key(2) });
    expect(await codeOf(createJweSealer(wrong.namedByKey()).unseal(sealed, A1))).toBe("seal.unknown_kid");
    const renamed = keyring("k2", { k9: key(1), k2: key(2) });
    expect(await codeOf(createJweSealer(renamed.namedByKey()).unseal(sealed, A1))).toBe("ok");
    expect(renamed.namedByKey().active).toBe(keyring("a", { a: key(2) }).namedByKey().active);
  });
});
