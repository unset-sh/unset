// The reset an operator runs before deploying over an older image (deploy/environments/staging/README.md, "Verify and
// recover"): that page's own SQL, on each schema the database can be at then.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { MIGRATIONS, migrate } from "@unset-sh/db/migrate";
import { SQL } from "bun";
import type { Did } from "../../shared/identity/index.ts";
import { createStandings } from "./authorizer.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";
import { createLogger } from "../../shared/log/index.ts";

const README = new URL("../../../../../deploy/environments/staging/README.md", import.meta.url);
const NEWEST = "99999999999999_";
const did = (name: string) => `did:plc:${name.padEnd(24, "2")}` as Did;
const [open, unrecorded, erased, leftover, outsider] = ["open", "unrecorded", "erased", "leftover", "outsider"].map(
  did,
) as [Did, Did, Did, Did, Did];

let postgres: TestPostgres;
const folders: string[] = [];
beforeAll(async () => {
  postgres = await startTestPostgres();
});
afterAll(async () => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  await postgres?.stop();
});

/**
 * A database migrated up to and including `last`, and how `migrator` connects to it. It also gets the view today's
 * `createStandings`, which this test looks through, reads; the reset itself does not use it.
 */
async function databaseAt(last: string) {
  const dir = mkdtempSync(join(tmpdir(), "migrations-"));
  folders.push(dir);
  cpSync(MIGRATIONS.dir, dir, {
    recursive: true,
    filter: (path) => !/^\d{14}_/.test(basename(path)) || basename(path) <= last || path.includes("_account_leaving"),
  });
  const name = await postgres.createDatabase();
  const connection = {
    hostname: postgres.host,
    port: postgres.port,
    database: name,
    username: "migrator",
    password: postgres.migratorPassword,
    tls: false as const,
  };
  const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });
  expect(await migrate({ connection, ...MIGRATIONS, dir, log: log as never, retryDelaysMs: [] })).toMatchObject({
    ok: true,
  });
  return { name, connection };
}

/** The one SQL block of the README that resets levels. */
async function resetSql(): Promise<string> {
  const blocks = [...(await Bun.file(README).text()).matchAll(/```sql\n([\s\S]*?)```/g)].map((block) => block[1] ?? "");
  const [reset, ...more] = blocks.filter((block) => block.includes("app.profile_level"));
  if (reset === undefined || more.length > 0) throw new Error("the README has no single reset");
  return reset;
}

test.each([
  ["the first with levels", "20261222090629_permission_facts"],
  ["the newest", NEWEST],
])("on %s schema the reset closes every member's page and queues it, and touches no one else's", async (_which, at) => {
  const { name, connection } = await databaseAt(at);
  for (const member of [open, unrecorded, erased])
    await postgres.sql(
      name,
      `WITH u AS (INSERT INTO auth."user" (name, email, "emailVerified")
         VALUES ('', '${createHash("sha256").update(member).digest("hex")}@did.invalid', false) RETURNING id)
       INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt")
         SELECT '${member}', 'atproto', id, now() FROM u`,
    );
  await postgres.sql(
    name,
    `INSERT INTO app.profile_level (did, visibility, verified, read_at) VALUES
       ('${open}', 'public', true, now()), ('${erased}', 'public', true, now()), ('${leftover}', 'public', true, now());
     INSERT INTO app.erased_member (did) VALUES ('${erased}');
     INSERT INTO appview.page_change (did, due_at, attempts) VALUES
       ('${open}', now() + interval '6 hours', 7), ('${outsider}', now() + interval '6 hours', 7)`,
  );
  const standings = createStandings(await postgres.connectAs(name, "backend"));
  const owners = [open, unrecorded, erased, outsider];
  expect([...(await standings(owners)).values()]).toEqual(["member", "member", "closed", "outsider"]);

  const migrator = new SQL({ adapter: "postgres", ...connection, max: 1 });
  try {
    await migrator.unsafe(await resetSql());
  } finally {
    await migrator.close();
  }

  expect([...(await standings(owners)).values()]).toEqual(["closed", "closed", "closed", "outsider"]);
  expect(await postgres.sql(name, "SELECT did, visibility, verified FROM app.profile_level ORDER BY did")).toBe(
    [`${open}|owner-only|f`, `${unrecorded}|owner-only|f`].join("\n"),
  );
  expect(await postgres.sql(name, "SELECT did, due_at <= now(), attempts FROM appview.page_change ORDER BY did")).toBe(
    [`${erased}|t|0`, `${open}|t|0`, `${outsider}|f|7`, `${unrecorded}|t|0`].join("\n"),
  );
});
