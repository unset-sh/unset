// roles.ts: the SCRAM verifier, the one statement sent, the checks that refuse
// before any connection, and the sync against real Postgres, checked against the verifier each role then holds. Every password is made at run
// time, so no credential-shaped literal sits in the repository.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Connection } from "@unset-sh/server-kit";
import { SQL } from "bun";
import {
  alterRolePasswordSql,
  type PasswordSyncOptions,
  ROSTER,
  type RosterEntry,
  scramVerifier,
  syncRolePasswords as syncIn,
} from "./roles.ts";
import { randomPassword, startTestPostgres, type TestPostgres } from "./test-database.ts";

const PASSWORD = randomBytes(24).toString("base64url");
const dir = mkdtempSync(join(tmpdir(), "backend-roles-"));
/** The sync in a session of its own, where the command gives it the migration's. */
async function syncRolePasswords(options: Omit<PasswordSyncOptions, "session"> & { readonly connection: Connection }) {
  const { connection, ...rest } = options;
  const session = new SQL({ adapter: "postgres", ...connection, max: 1, connectionTimeout: 5 });
  try {
    return await syncIn({ ...rest, session });
  } finally {
    await session.close({ timeout: 0 }).catch(() => undefined);
  }
}

/** Nothing listens on port 1: a sync that got as far as connecting would report `database`. */
const NOWHERE = {
  hostname: "127.0.0.1",
  port: 1,
  database: "unset",
  username: "migrator",
  password: "x",
  tls: false as const,
};

/** Writes a fresh password file for each role of `roster` and returns them by role. */
function newPasswords(folder: string, roster: readonly RosterEntry[]): Record<string, string> {
  const passwords: Record<string, string> = {};
  for (const role of roster) {
    passwords[role.name] = randomPassword();
    writeFileSync(join(folder, role.passwordFrom), `${passwords[role.name]}\n`);
  }
  return passwords;
}

describe("role passwords", () => {
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("scram_verifier_matches_the_rfc_vector", () => {
    // RFC 7677 section 3: user "user", password "pencil". The proof and signature the RFC lists follow from the
    // verifier's StoredKey and ServerKey, so a verifier that matches them is the one PostgreSQL derives at login.
    const salt = "W22ZaJ0SNY7soEsUEjb6gQ==";
    const verifier = scramVerifier("pencil", Buffer.from(salt, "base64"), 4096);
    const match = /^SCRAM-SHA-256\$4096:([^$]+)\$([^:]+):(.+)$/.exec(verifier);
    expect(match?.[1]).toBe(salt);
    const storedKey = Buffer.from(match?.[2] ?? "", "base64");
    const serverKey = Buffer.from(match?.[3] ?? "", "base64");
    const nonce = "rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0";
    const auth = `n=user,r=rOprNGfwEbeRWgbNEkqO,r=${nonce},s=${salt},i=4096,c=biws,r=${nonce}`;
    const hmac = (key: Buffer) => createHmac("sha256", key).update(auth).digest();
    const proof = Buffer.from("dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=", "base64");
    const clientKey = Buffer.from(hmac(storedKey).map((byte, i) => byte ^ (proof[i] ?? 0)));
    expect(createHash("sha256").update(clientKey).digest()).toEqual(storedKey);
    expect(hmac(serverKey).toString("base64")).toBe("6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=");
  });

  test("the_init_script_matches_the_rfc_verifier", () => {
    // The Postgres init image does not run this module. The init script repeats scramVerifier(); this checks it
    // still emits the RFC 7677 vector above, which is the string PostgreSQL stores as-is.
    const root = join(import.meta.dirname, "../../..");
    const text = readFileSync(join(root, "deploy/environments/staging/postgres/init-app.sh"), "utf8");
    expect(text).not.toContain("pg_read_file");
    expect(text).not.toContain("PASSWORD :'pw'");
    expect(text).toContain("PASSWORD '${verifier}'");
    const begin = text.indexOf("# scram-verifier-begin\n");
    const end = text.indexOf("# scram-verifier-end\n");
    expect(begin).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(begin);
    const block = text.slice(begin, end);
    const salt = "W22ZaJ0SNY7soEsUEjb6gQ==";
    const file = join(dir, "rfc-pencil");
    writeFileSync(file, "pencil\n\n");
    const run = (passwordFile: string) =>
      spawnSync("bash", ["-c", `${block}\nscram_verifier "$1" "$2" "$3"`, "bash", passwordFile, salt, "4096"], {
        encoding: "utf8",
      });
    const result = run(file);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const fromScript = result.stdout.replace(/\n$/, "");
    expect(fromScript).toBe(scramVerifier("pencil", Buffer.from(salt, "base64"), 4096));
    expect(fromScript).not.toContain("pencil");
    writeFileSync(file, "pencil");
    expect(run(file).stdout.replace(/\n$/, "")).toBe(fromScript);
    const safe = spawnSync("bash", ["-c", `${block}\nverifier_is_safe "$1"`, "bash", fromScript], {
      encoding: "utf8",
    });
    expect(safe.status).toBe(0);
    const injected = spawnSync(
      "bash",
      ["-c", `${block}\nverifier_is_safe "$1"`, "bash", `${fromScript.slice(0, 20)}'; DROP ROLE x; --`],
      { encoding: "utf8" },
    );
    expect(injected.status).not.toBe(0);
    const marker = "cleartext-marker";
    const badFile = join(dir, "not-ascii");
    writeFileSync(badFile, `${marker}-é\n`);
    const refused = run(badFile);
    expect(refused.status).not.toBe(0);
    expect(refused.stdout).not.toContain(marker);
    expect(refused.stderr).not.toContain(marker);
  });

  test("the_salt_is_random", () => {
    expect(scramVerifier(PASSWORD)).not.toBe(scramVerifier(PASSWORD));
  });

  test("the_password_is_never_sent_in_clear", () => {
    const verifier = scramVerifier(PASSWORD);
    const sql = alterRolePasswordSql("backend", verifier);
    expect(sql).toBe(`ALTER ROLE "backend" PASSWORD '${verifier}'`);
    expect(sql).not.toContain(PASSWORD);
    expect(() => alterRolePasswordSql("backend", PASSWORD)).toThrow("refused");
    expect(() => alterRolePasswordSql("backend", `${verifier}'; DROP ROLE backend; --`)).toThrow("refused");
    expect(() => alterRolePasswordSql('backend" SUPERUSER --', verifier)).toThrow("refused");
  });

  test("a_bad_roster_is_refused_before_connecting", async () => {
    for (const roster of [
      [{ name: 'backend" SUPERUSER --', passwordFrom: "pg_backend_password" }],
      [{ name: "Backend", passwordFrom: "pg_backend_password" }],
      [{ name: "backend", passwordFrom: "../../etc/passwd" }],
    ]) {
      expect(await syncRolePasswords({ connection: NOWHERE, secretsDir: dir, roster })).toEqual({
        ok: false,
        reason: "roster_invalid",
        role: roster[0]?.name as string,
      });
    }
  });

  test("a_missing_short_or_non_ascii_file_is_refused_before_connecting", async () => {
    const roster = [{ name: "backend", passwordFrom: "pg_backend_password" }];
    const sync = () => syncRolePasswords({ connection: NOWHERE, secretsDir: dir, roster });
    expect(await sync()).toEqual({ ok: false, reason: "secret_unreadable", role: "backend" });
    writeFileSync(join(dir, "pg_backend_password"), "short\n");
    expect(await sync()).toEqual({ ok: false, reason: "secret_unreadable", role: "backend" });
    writeFileSync(join(dir, "pg_backend_password"), `${"é".repeat(20)}\n`);
    expect(await sync()).toEqual({ ok: false, reason: "secret_not_ascii", role: "backend" });
    writeFileSync(join(dir, "pg_backend_password"), `${PASSWORD}\n`);
    expect(await sync()).toEqual({ ok: false, reason: "database" });
  });
});

describe("role passwords against Postgres", () => {
  let pg: TestPostgres;
  let database: string;
  /** The deployed roster on roles of this file's own: the server's are shared with the files beside it. */
  let roster: readonly RosterEntry[];
  const named = (name: string) => roster.find((role) => role.name.endsWith(`_${name}`))?.name ?? "";
  const secrets = mkdtempSync(join(tmpdir(), "backend-role-passwords-"));
  beforeAll(async () => {
    pg = await startTestPostgres();
    database = await pg.migratedDatabase();
    const own = await pg.rolesOfItsOwn(ROSTER.map(({ name }) => name));
    roster = ROSTER.map((role, i) => ({ ...role, name: own[i] ?? "" }));
  });
  afterAll(async () => {
    await pg.stop();
    rmSync(secrets, { recursive: true, force: true });
  });
  const asMigrator = () => ({
    hostname: pg.host,
    port: pg.port,
    database,
    username: "migrator",
    password: pg.migratorPassword,
    tls: false as const,
  });
  /**
   * Whether the server holds `password` for `role`: the stored verifier recomputed from it with the stored salt and
   * iterations. It does not depend on pg_hba, which a disposable test cluster may set to trust.
   */
  async function holds(role: string, password: string): Promise<boolean> {
    const stored = await pg.sql("postgres", `SELECT rolpassword FROM pg_authid WHERE rolname = '${role}'`);
    const match = /^SCRAM-SHA-256\$(\d+):([^$]+)\$/.exec(stored);
    if (match === null) return false;
    return scramVerifier(password, Buffer.from(match[2] as string, "base64"), Number(match[1])) === stored;
  }

  test("each_role_holds_its_file's_password_and_a_rotation_replaces_it", async () => {
    const first = newPasswords(secrets, roster);
    expect(await syncRolePasswords({ connection: asMigrator(), secretsDir: secrets, roster })).toEqual({
      ok: true,
      roles: ["backend", "backend_auth", "door", "indexer", "plugin_operator", "deletion_reader"].map(named),
    });
    for (const role of roster) expect(await holds(role.name, first[role.name] as string)).toBe(true);
    const second = newPasswords(secrets, roster);
    expect((await syncRolePasswords({ connection: asMigrator(), secretsDir: secrets, roster })).ok).toBe(true);
    for (const role of roster) {
      expect(await holds(role.name, second[role.name] as string)).toBe(true);
      expect(await holds(role.name, first[role.name] as string)).toBe(false);
    }
  });

  test("the_roster_holds_the_settings_the_migrations_give_each_role", async () => {
    for (const { name, settings } of ROSTER) {
      const set = await pg.sql(database, `SELECT unnest(rolconfig) FROM pg_roles WHERE rolname = '${name}'`);
      const listed = Object.entries(settings ?? {}).map(([key, value]) => `${key}=${value === "" ? '""' : value}`);
      expect([name, set.split("\n").toSorted()]).toEqual([name, listed.toSorted()]);
    }
  });

  test("a_run_takes_away_what_a_login_set_for_itself_and_sets_the_roster's_settings_again", async () => {
    newPasswords(secrets, roster);
    const sync = () => syncRolePasswords({ connection: asMigrator(), secretsDir: secrets, roster });
    const kept = () =>
      pg.sql(
        database,
        `SELECT r.rolname, coalesce(d.datname, 'everywhere'), unnest(s.setconfig) FROM pg_db_role_setting s
           JOIN pg_roles r ON r.oid = s.setrole LEFT JOIN pg_database d ON d.oid = s.setdatabase
          WHERE r.rolname IN (${roster.map(({ name }) => `'${name}'`).join(", ")}) ORDER BY 1, 2, 3`,
      );
    expect((await sync()).ok).toBe(true);
    const before = await kept();
    expect(before).toContain(`${named("backend")}|everywhere|statement_timeout=2s`);
    // The optional one has no password then, and loses its own settings all the same.
    writeFileSync(join(secrets, "pg_plugin_operator_password"), "");
    for (const name of [named("indexer"), named("plugin_operator")])
      await pg.sql(
        database,
        `SET ROLE ${name}; ALTER ROLE ${name} SET default_transaction_read_only = on;
         ALTER ROLE ${name} SET statement_timeout = 0; ALTER ROLE ${name} IN DATABASE ${database} SET lock_timeout = 0`,
      );
    expect(await kept()).not.toBe(before);
    expect((await sync()).ok).toBe(true);
    expect(await kept()).toBe(before);
  });

  test("runs at the same moment wait for each other, and each sets every password or none", async () => {
    const runs = 4;
    const folders = Array.from({ length: runs }, () => mkdtempSync(join(tmpdir(), "backend-role-passwords-")));
    try {
      const given = folders.map((folder) => newPasswords(folder, roster));
      const results = await Promise.all(
        folders.map((secretsDir) => syncRolePasswords({ connection: asMigrator(), secretsDir, roster })),
      );
      expect(results.map((result) => result.ok || result)).toEqual(Array.from({ length: runs }, () => true));
      const whole = await Promise.all(
        given.map(async (passwords) =>
          (await Promise.all(roster.map(({ name }) => holds(name, passwords[name] as string)))).every(Boolean),
        ),
      );
      expect(whole.filter(Boolean)).toHaveLength(1);
    } finally {
      for (const folder of folders) rmSync(folder, { recursive: true, force: true });
    }
  });

  test("an_optional_password_goes_only_when_its_file_says_so_by_being_empty", async () => {
    const passwords = newPasswords(secrets, roster);
    const operator = named("plugin_operator");
    const file = join(secrets, "pg_plugin_operator_password");
    const others = ["backend", "backend_auth", "door", "indexer", "deletion_reader"].map(named);
    const sync = (roles = roster) =>
      syncRolePasswords({ connection: asMigrator(), secretsDir: secrets, roster: roles });
    const hasNone = async () =>
      (await pg.sql("postgres", `SELECT rolpassword IS NULL FROM pg_authid WHERE rolname = '${operator}'`)) === "t";
    expect(await sync()).toEqual({ ok: true, roles: others.toSpliced(-1, 0, operator) });
    expect(await holds(operator, passwords[operator] as string)).toBe(true);
    // A file that is gone may be a mistake: nothing changes, for any role.
    rmSync(file);
    const kept = passwords[named("backend")] as string;
    writeFileSync(join(secrets, "pg_backend_password"), `${randomPassword()}\n`);
    expect(await sync()).toEqual({ ok: false, reason: "password_file_missing", role: operator });
    expect(await sync()).toEqual({ ok: false, reason: "password_file_missing", role: operator });
    expect(await holds(operator, passwords[operator] as string)).toBe(true);
    expect(await holds(named("backend"), kept)).toBe(true);
    for (const empty of ["", "\n"]) {
      writeFileSync(file, `${passwords[operator]}\n`);
      expect((await sync()).ok).toBe(true);
      writeFileSync(file, empty);
      expect(await sync()).toEqual({ ok: true, roles: others });
      expect(await hasNone()).toBe(true);
    }
    // Switched off, it needs no file again.
    rmSync(file);
    expect(await sync()).toEqual({ ok: true, roles: others });
    // Not made yet, it has none to take away.
    const later = roster.map((role) => (role.name === operator ? { ...role, name: "nobody_here" } : role));
    expect((await sync(later)).ok).toBe(true);
    rmSync(join(secrets, "pg_indexer_password"));
    expect(await sync()).toMatchObject({ ok: false });
    // Empty is an answer for an optional one only.
    writeFileSync(join(secrets, "pg_indexer_password"), "");
    expect(await sync()).toMatchObject({ ok: false, reason: "secret_unreadable", role: named("indexer") });
  });

  test("an_operator_password_from_before_the_note_is_kept_by_a_run_that_has_it_in_the_file", async () => {
    const passwords = newPasswords(secrets, roster);
    const operator = named("plugin_operator");
    const earlier = passwords[operator] as string;
    // As the release before left it: a password, and nothing that says a run set it.
    await pg.sql("postgres", `ALTER ROLE ${operator} PASSWORD '${earlier}'`);
    await pg.sql("postgres", `COMMENT ON ROLE ${operator} IS NULL`);
    const sync = () => syncRolePasswords({ connection: asMigrator(), secretsDir: secrets, roster });
    expect((await sync()).ok).toBe(true);
    expect(await holds(operator, earlier)).toBe(true);
    // From then on a file that goes missing stops the run.
    rmSync(join(secrets, "pg_plugin_operator_password"));
    expect(await sync()).toEqual({ ok: false, reason: "password_file_missing", role: operator });
    expect(await holds(operator, earlier)).toBe(true);
  });

  test("the_server_stores_a_scram_verifier_never_the_password", async () => {
    const passwords = newPasswords(secrets, roster);
    expect((await syncRolePasswords({ connection: asMigrator(), secretsDir: secrets, roster })).ok).toBe(true);
    const stored = await pg.sql("postgres", `SELECT rolpassword FROM pg_authid WHERE rolname = '${named("backend")}'`);
    expect(stored).toMatch(/^SCRAM-SHA-256\$4096:/);
    expect(stored).not.toContain(passwords[named("backend")] as string);
  });

  test("a_missing_role_sets_no_password_at_all", async () => {
    const passwords = newPasswords(secrets, roster);
    writeFileSync(join(secrets, "pg_nobody_here_password"), `${randomPassword()}\n`);
    const more = [...roster, { name: "nobody_here", passwordFrom: "pg_nobody_here_password" }];
    expect(await syncRolePasswords({ connection: asMigrator(), secretsDir: secrets, roster: more })).toEqual({
      ok: false,
      reason: "role_absent",
      role: "nobody_here",
    });
    expect(await holds(named("backend"), passwords[named("backend")] as string)).toBe(false);
  });
});
