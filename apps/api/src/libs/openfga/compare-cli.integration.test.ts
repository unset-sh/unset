// `authz:compare` as an operator runs it: a process of its own over real Postgres, as `backend`, and a real OpenFGA
// (FGA_URL, FGA_KEY). It must say "the same" of two stores told the same things, and exit 1 on any one difference.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Did } from "../../domains/identity/index.ts";
import { startTestMembers } from "../auth/test-members.ts";
import { startTestPostgres, type TestPostgres } from "../postgres/test-database.ts";
import { startTestOpenFga } from "./test-store.ts";

const OPEN = "did:web:open.example" as Did;
const CLOSED = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const ERASED = "did:plc:cccccccccccccccccccccccc" as Did;

let postgres: TestPostgres;
let database: string;
let secrets: string;
let members: Awaited<ReturnType<typeof startTestMembers>>;
let env: Record<string, string>;
let access: Awaited<ReturnType<typeof startTestOpenFga>>["access"];

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  const backend = await postgres.connectionAs(database, "backend");
  const fga = await startTestOpenFga(fetch);
  access = fga.access;
  secrets = await mkdtemp(join(tmpdir(), "authz-compare-"));
  const secretFile = async (name: string, value: string) => {
    await writeFile(join(secrets, name), value, { mode: 0o600 });
    return join(secrets, name);
  };
  env = {
    PATH: process.env.PATH ?? "",
    UNSET_ENV: "test",
    PG_HOST: backend.hostname,
    PG_PORT: String(backend.port),
    PG_DATABASE: database,
    PG_USER: backend.username,
    PG_PASSWORD_FILE: await secretFile("pg", backend.password),
    PG_SSLMODE: "disable",
    OPENFGA_URL: fga.store.url,
    OPENFGA_STORE_ID: fga.store.storeId,
    OPENFGA_MODEL_ID: fga.store.modelId,
    OPENFGA_KEY_FILE: await secretFile("fga", fga.store.key),
  };
  members = await startTestMembers(postgres, database, "http://127.0.0.1:8080");
  for (const did of [OPEN, CLOSED, ERASED]) await members.signIn(did);
  await postgres.sql(
    database,
    `INSERT INTO app.erased_member (did) VALUES ('${ERASED}');
     INSERT INTO app.profile_level (did, visibility, verified) VALUES ('${OPEN}', 'public', true), ('${CLOSED}', 'public', false);
     INSERT INTO app.plugin_installation (did, plugin, enabled, operations, updated_at)
       VALUES ('${OPEN}', 'music', true, '["sh.unset.plugin.storage.write"]', now())`,
  );
  for (const did of [OPEN, CLOSED]) {
    await access.facts.recordProfileOwner(did);
    await access.facts.recordAccountOwner(did);
  }
  await access.facts.recordProfileVisibility(OPEN, "public");
  await access.plugins.project(OPEN, "music", { enabled: true, operations: ["sh.unset.plugin.storage.write"] });
});
afterAll(async () => {
  await rm(secrets, { recursive: true, force: true });
  await members.close();
  await postgres.stop();
});

async function compared(over: Record<string, string> = {}) {
  const run = Bun.spawn(["bun", join(import.meta.dirname, "compare-cli.ts")], {
    env: { ...env, ...over },
    stdout: "pipe",
    stderr: "ignore",
  });
  const [code, out] = await Promise.all([run.exited, new Response(run.stdout).text()]);
  return { code, counts: out === "" ? null : (JSON.parse(out) as unknown) };
}

test("two stores that were told the same agree, until only one holds a level, an owner or a plugin's grant", async () => {
  expect(await compared()).toEqual({ code: 0, counts: { missing: {}, extra: {} } });
  // More than one page of the store's own list, so the last of it is read too.
  const others = Array.from({ length: 60 }, (_, n) => `did:plc:${String(n).padStart(24, "a")}` as Did);
  for (const did of others) await access.facts.recordProfileOwner(did);
  await access.facts.recordProfileVisibility(CLOSED, "public");
  await access.facts.recordProfileVisibility(OPEN, "signed-in");
  await access.plugins.project(OPEN, "music", { enabled: false, operations: ["sh.unset.plugin.storage.write"] });
  await access.facts.recordAccountOwner(ERASED);
  expect(await compared()).toEqual({
    code: 1,
    counts: { missing: { public_viewer: 2, enabled: 1 }, extra: { owner: 61, public_viewer: 2, signed_in_viewer: 1 } },
  });
});

test("nothing is compared while an erasure is pending, as Postgres then decides more than its facts say", async () => {
  const before = await compared();
  await postgres.sql(database, `INSERT INTO app.erasure_pending (did, next_at) VALUES ('${OPEN}', now())`);
  expect(await compared()).toEqual({ code: 1, counts: { erasuresPending: 1 } });
  await postgres.sql(database, "DELETE FROM app.erasure_pending");
  expect(await compared()).toEqual(before);
});

test("a store that does not answer is no agreement", async () => {
  expect(await compared({ OPENFGA_URL: "http://127.0.0.1:9" })).toEqual({ code: 1, counts: null });
});
