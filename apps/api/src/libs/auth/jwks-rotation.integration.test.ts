import { createPublicKey, verify, type JsonWebKeyInput } from "node:crypto";
import { symmetricDecrypt } from "better-auth/crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Secret } from "@unset-sh/server-kit";
import { startTestPostgres, type TestPostgres } from "../postgres/test-database.ts";
import { createLogger } from "../../shared/log/index.ts";
import type { Grant } from "../atproto/oauth/grant.ts";
import { JWKS_GRACE_S, JWKS_ROTATION_S, type AuthOptions } from "./better-auth.ts";
import { createAuth, createAuthDatabase } from "./index.ts";

const log = createLogger({
  service: "backend",
  commit: "0".repeat(40),
  env: "test",
  write: () => undefined,
});
const DAY_MS = 24 * 60 * 60 * 1000;

let postgres: TestPostgres;
let database: AuthOptions["database"];
let name: string;

beforeAll(async () => {
  postgres = await startTestPostgres();
  name = await postgres.migratedDatabase();
  database = createAuthDatabase({
    connection: await postgres.connectionAs(name, "backend_auth"),
    max: 2,
    connectTimeoutS: 5,
  });
});

beforeEach(async () => {
  await postgres.empty(name);
});

afterAll(async () => {
  await database?.close();
  await postgres?.stop();
});

const auth = () =>
  createAuth({
    database,
    secret: new Secret("s".repeat(48)),
    webOrigin: "https://web.test",
    grant: {} as Grant,
    facts: {
      recordProfileOwner: async () => undefined,
      recordAccountOwner: async () => undefined,
    },
    erase: async () => undefined,
    returned: async () => undefined,
    deleting: async () => false,
    clientMetadataFetch: async () => new Response(null, { status: 404 }),
    log,
  });

const sign = async (instance: ReturnType<typeof auth>) =>
  (
    await instance.api.signJWT({
      body: { payload: { sub: "member", aud: "https://web.test" } },
    })
  ).token;

type Jwk = JsonWebKeyInput["key"] & { kid: string };

const served = async (instance: ReturnType<typeof auth>) => (await instance.api.getJwks()) as { keys: Jwk[] };

const header = (token: string) =>
  JSON.parse(Buffer.from(token.split(".")[0] ?? "", "base64url").toString()) as { kid: string; alg: string };

const kidOf = (token: string) => header(token).kid;

function verifiesAgainst(keys: Jwk[], token: string): boolean {
  const jwk = keys.find((key) => key.kid === kidOf(token));
  if (jwk === undefined) return false;
  expect(header(token).alg).toBe("EdDSA");
  const [head, body, signature] = token.split(".");
  return verify(
    null,
    Buffer.from(`${head}.${body}`),
    createPublicKey({ key: jwk, format: "jwk" }),
    Buffer.from(signature ?? "", "base64url"),
  );
}

const firstExpiry = async () =>
  Number(
    await postgres.sql(
      name,
      `SELECT (extract(epoch FROM "expiresAt") * 1000)::bigint FROM auth.jwks ORDER BY "createdAt" LIMIT 1`,
    ),
  );

describe("JWKS rotation", () => {
  test("a new key expires after the rotation interval", async () => {
    const before = Date.now();
    await sign(auth());
    const expiresAt = await firstExpiry();
    expect(expiresAt).toBeGreaterThanOrEqual(before + JWKS_ROTATION_S * 1000);
    expect(expiresAt).toBeLessThan(Date.now() + JWKS_ROTATION_S * 1000 + 60_000);
  });

  test("after a forced rotation the JWKS lists both keys and the old token still verifies", async () => {
    const instance = auth();
    const old = await sign(instance);
    await postgres.sql(name, `UPDATE auth.jwks SET "expiresAt" = now() - interval '1 day'`);

    const fresh = await sign(instance);
    expect(kidOf(fresh)).not.toBe(kidOf(old));

    const jwks = await served(instance);
    expect(jwks.keys.map((key) => key.kid).sort()).toEqual([kidOf(old), kidOf(fresh)].sort());
    expect(verifiesAgainst(jwks.keys, old)).toBe(true);
    expect(verifiesAgainst(jwks.keys, fresh)).toBe(true);
    expect((await instance.api.verifyJWT({ body: { token: old } })).payload?.sub).toBe("member");
  });

  test("a key past its grace period leaves the JWKS", async () => {
    const instance = auth();
    const old = await sign(instance);
    await postgres.sql(
      name,
      `UPDATE auth.jwks SET "expiresAt" = now() - interval '${String(JWKS_GRACE_S * 1000 + DAY_MS)} milliseconds'`,
    );
    const fresh = await sign(instance);

    const kids = (await served(instance)).keys.map((key) => key.kid);
    expect(kids).toContain(kidOf(fresh));
    expect(kids).not.toContain(kidOf(old));
  });

  test("the stored private key is encrypted under the Better Auth secret, not plain text", async () => {
    await sign(auth());
    const stored = await postgres.sql(name, `SELECT "privateKey" FROM auth.jwks ORDER BY "createdAt" LIMIT 1`);
    const parsed = (() => {
      try {
        return JSON.parse(stored) as unknown;
      } catch {
        return undefined;
      }
    })();
    const plain = JSON.parse(await symmetricDecrypt({ key: "s".repeat(48), data: String(parsed) })) as { d: string };

    expect(typeof parsed).toBe("string");
    expect(typeof plain.d).toBe("string");
    expect(stored.includes(plain.d)).toBe(false);
    expect(stored.includes('"d"')).toBe(false);
  });
});
