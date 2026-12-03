// The security email a chat notice goes to, against the migrated database: only one proven by the given time.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createLogger } from "../../shared/log/index.ts";
import { startTestPostgres, type TestPostgres } from "../postgres/test-database.ts";
import { createAuthDatabase } from "./database.ts";
import { createMemberEmail } from "./member-user.ts";

const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });

let postgres: TestPostgres;
let database: string;
let close: () => Promise<void>;
let memberEmail: ReturnType<typeof createMemberEmail>;
const admin = (text: string) => postgres.sql(database, text);

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  const authDatabase = createAuthDatabase({
    connection: await postgres.connectionAs(database, "backend_auth"),
    max: 2,
    connectTimeoutS: 5,
    log,
  });
  close = authDatabase.close;
  memberEmail = createMemberEmail(authDatabase);
});

afterAll(async () => {
  await close?.();
  await postgres?.stop();
});

const userWith = async (n: number, email: string | null, verifiedAt: string | null) =>
  admin(`INSERT INTO auth."user" (name, email, "emailVerified", "securityEmail", "securityEmailVerifiedAt")
    VALUES ('', '${String(n).repeat(64)}@did.invalid', false, ${email === null ? "NULL" : `'${email}'`}, ${verifiedAt ?? "NULL"})
    RETURNING id`);

test("a security email proven before the cut-off is answered; one proven since, or never, is not", async () => {
  const dayAgo = new Date(Date.now() - 86_400_000);
  const old = await userWith(1, "old@example.test", "now() - interval '2 days'");
  const fresh = await userWith(2, "fresh@example.test", "now() - interval '1 hour'");
  const unproven = await userWith(3, "unproven@example.test", null);
  expect(await memberEmail(old, dayAgo)).toBe("old@example.test");
  expect(await memberEmail(fresh, dayAgo)).toBeNull();
  expect(await memberEmail(unproven, dayAgo)).toBeNull();
});
