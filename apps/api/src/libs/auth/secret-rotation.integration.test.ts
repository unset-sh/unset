// Rotating Better Auth's secret (BETTER_AUTH_SECRETS_FILE): what a member keeps across it. Encrypted data, written
// under the single secret or an older version, still opens; a session token signed under an older version does not.
import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Secret } from "@unset-sh/server-kit";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { startTestPostgres, type TestPostgres } from "../postgres/test-database.ts";
import { createLogger } from "../../shared/log/index.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { Grant } from "../atproto/oauth/grant.ts";
import { placeholderEmail } from "./atproto-plugin.ts";
import type { AuthOptions } from "./better-auth.ts";
import { createAuth, createAuthDatabase } from "./index.ts";
import { parseAuthSecrets } from "./secrets.ts";

const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });
const SINGLE = "s".repeat(48);
const V1 = "1".repeat(48);
const V2 = "2".repeat(48);

let postgres: TestPostgres;
let closeAuth: () => Promise<void>;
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
  closeAuth = database.close;
});

afterAll(async () => {
  await closeAuth?.();
  await postgres?.stop();
});

const authWith = (keys: Pick<AuthOptions, "secret" | "secrets">) =>
  createAuth({
    database,
    ...keys,
    webOrigin: "https://web.test",
    grant: {} as Grant,
    facts: { recordProfileOwner: async () => undefined, recordAccountOwner: async () => undefined },
    erase: async () => undefined,
    returned: async () => undefined,
    deleting: async () => false,
    clientMetadataFetch: async () => new Response(null, { status: 404 }),
    log,
  });

const secrets = (raw: string) => {
  const parsed = parseAuthSecrets(raw);
  if (parsed === undefined) throw new Error("secrets refused");
  return parsed;
};

const signedWith = (token: string, secret: string) =>
  `${token}.${createHmac("sha256", secret).update(token).digest("base64")}`;

let users = 0;
async function sessionToken(auth: ReturnType<typeof createAuth>): Promise<string> {
  const { adapter, internalAdapter } = await auth.$context;
  users += 1;
  const did = `did:plc:${"r".repeat(23)}${"abcdefgh"[users]}` as Did;
  await postgres.sql(
    name,
    `INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${did}', 's1.k1.x', 'k1', now())`,
  );
  const now = new Date();
  const user = await adapter.create<Record<string, unknown>, { id: string }>({
    model: "user",
    data: { name: "", email: placeholderEmail(did), emailVerified: false, createdAt: now, updatedAt: now },
  });
  return (await internalAdapter.createSession(user.id, false, { did })).token;
}

const signedIn = async (auth: ReturnType<typeof createAuth>, bearer: string) =>
  (await auth.api.getSession({ headers: new Headers({ authorization: `Bearer ${bearer}` }) })) !== null;

describe("secret rotation", () => {
  test("data encrypted under the single secret opens once versioned secrets take over", async () => {
    const before = await authWith({ secret: new Secret(SINGLE) }).$context;
    const sealed = await symmetricEncrypt({ key: before.secretConfig, data: "totp-seed" });
    const after = await authWith({ secret: new Secret(SINGLE), secrets: secrets(`1:${V1}`) }).$context;
    expect(await symmetricDecrypt({ key: after.secretConfig, data: sealed })).toBe("totp-seed");
  });

  test("data encrypted under version 1 opens after version 2 becomes current, and new data uses version 2", async () => {
    const before = await authWith({ secrets: secrets(`1:${V1}`) }).$context;
    const sealed = await symmetricEncrypt({ key: before.secretConfig, data: "backup-codes" });
    const after = await authWith({ secrets: secrets(`2:${V2},1:${V1}`) }).$context;
    expect(await symmetricDecrypt({ key: after.secretConfig, data: sealed })).toBe("backup-codes");
    expect(await symmetricEncrypt({ key: after.secretConfig, data: "x" })).toStartWith("$ba$2$");
  });

  test("version 1 holding the single secret's value keeps every session; the current version signs", async () => {
    const before = authWith({ secret: new Secret(SINGLE) });
    const token = await sessionToken(before);
    const switched = authWith({ secret: new Secret(SINGLE), secrets: secrets(`1:${SINGLE}`) });
    expect(await signedIn(switched, signedWith(token, SINGLE))).toBe(true);
    expect((await switched.$context).secret).toBe(SINGLE);
  });

  test("a new current version ends sessions signed under the old one, and signs with the new", async () => {
    const before = authWith({ secrets: secrets(`1:${V1}`) });
    const token = await sessionToken(before);
    expect(await signedIn(before, signedWith(token, V1))).toBe(true);
    const after = authWith({ secrets: secrets(`2:${V2},1:${V1}`) });
    expect(await signedIn(after, signedWith(token, V1))).toBe(false);
    expect(await signedIn(after, signedWith(token, V2))).toBe(true);
  });

  test("no secret at all refuses to start", () => {
    expect(() => authWith({})).toThrow();
  });
});
