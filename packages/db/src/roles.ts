// The runtime roles' passwords, on Bun.sql. For each runtime role (migration 0002) `migrator` sends `ALTER ROLE <role>
// PASSWORD '<SCRAM verifier>'`. The verifier is computed here, so the cleartext never reaches the server, its log or
// pg_stat_activity: PostgreSQL stores a password already in SCRAM format as it is (`SCRAM-SHA-256$<iterations>:<salt>$
// <StoredKey>:<ServerKey>`, Base64 fields). ALTER ROLE takes no bound parameter, so the statement goes through
// `unsafe`, built only from a checked role name and a checked verifier. Rotation: change the secret file and run
// migrate again. It logs nothing; no result or error carries a password.
import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SQL } from "bun";
import { sqlstateOf } from "./db.ts";
import { defineConfig, loadConfig, type Secret, secretFile } from "@unset-sh/server-kit";

/** PostgreSQL 18's default scram_iterations. */
const ITERATIONS = 4096;
/** How long to wait for another run at the roles, as long as the migrations wait for their lock. */
const LOCK_WAIT = "60s";
const ROLE_NAME = /^[a-z][a-z0-9_]{0,62}$/;
const PASSWORD_FILE = /^pg_[a-z0-9_]+_password$/;
/** Printable ASCII, which SASLprep (RFC 4013 section 2) leaves unchanged, so the server derives the same keys. */
const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;
const VERIFIER = /^SCRAM-SHA-256\$\d+:[A-Za-z0-9+/]+={0,2}\$[A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$/;

export type RosterEntry = {
  readonly name: string;
  readonly passwordFrom: string;
  /**
   * A deployment may do without its password: nobody logs in with the role then. An empty file takes a password away; a
   * file that is not there does only where no run has set one.
   */
  readonly optional?: true;
  /** What the role's sessions start with, as its migration set it. A login can change its own, so each run sets them again. */
  readonly settings?: Readonly<Record<string, string>>;
};

const SETTINGS = {
  idle_in_transaction_session_timeout: "10s",
  idle_session_timeout: "10min",
  lock_timeout: "3s",
  search_path: "",
  statement_timeout: "2s",
  TimeZone: "UTC",
} as const;
const SLOWER = { ...SETTINGS, statement_timeout: "5s" } as const;

/** The login roles migration 0002 (chat_door for `door`, appview for `indexer`, plugin_operator and deletion_reader for their own) creates, each with the secret file deployment mounts for it. */
export const ROSTER: readonly RosterEntry[] = [
  { name: "backend", passwordFrom: "pg_backend_password", settings: SETTINGS },
  { name: "backend_auth", passwordFrom: "pg_backend_auth_password", settings: SETTINGS },
  { name: "door", passwordFrom: "pg_door_password", settings: SETTINGS },
  { name: "indexer", passwordFrom: "pg_indexer_password", settings: SLOWER },
  { name: "plugin_operator", passwordFrom: "pg_plugin_operator_password", optional: true, settings: SLOWER },
  { name: "deletion_reader", passwordFrom: "pg_deletion_reader_password", optional: true, settings: SLOWER },
];

export type PasswordSyncResult =
  | { readonly ok: true; readonly roles: readonly string[] }
  | {
      readonly ok: false;
      readonly reason:
        | "roster_invalid"
        | "secret_unreadable"
        | "secret_not_ascii"
        | "role_absent"
        | "password_file_missing"
        | "database";
      /** The roster role at fault, when there is one. */
      readonly role?: string;
      readonly sqlstate?: string;
    };

export type PasswordSyncOptions = {
  /** The run's own session, as `migrator`, which created the roster roles. It holds the run's lock: if it ends, so does this. */
  readonly session: SQL;
  /** The folder holding the password files (Compose: /run/secrets). */
  readonly secretsDir: string;
  readonly roster?: readonly RosterEntry[];
};

const hmac = (key: Buffer, text: string): Buffer => createHmac("sha256", key).update(text).digest();

/** The SCRAM-SHA-256 verifier PostgreSQL stores for `password` (RFC 5802 section 3, RFC 7677). */
export function scramVerifier(password: string, salt: Buffer = randomBytes(16), iterations = ITERATIONS): string {
  const salted = pbkdf2Sync(password, salt, iterations, 32, "sha256");
  const storedKey = createHash("sha256").update(hmac(salted, "Client Key")).digest();
  const serverKey = hmac(salted, "Server Key");
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${storedKey.toString("base64")}:${serverKey.toString("base64")}`;
}

/** The one statement sent per role: the name quoted as an identifier, the verifier as a literal; never a password. */
export function alterRolePasswordSql(role: string, verifier: string): string {
  if (!ROLE_NAME.test(role) || !VERIFIER.test(verifier)) throw new Error("refused: not a role name or verifier");
  return `ALTER ROLE "${role}" PASSWORD '${verifier}'`;
}

/**
 * Takes the server's one turn to change `role`, until the transaction ends. Two ALTER ROLE at once do not wait for each
 * other: the second fails with XX000, "tuple concurrently updated". The migrations' lock is not enough, as Postgres keeps
 * advisory locks for each database and roles for the whole server, and it goes with its connection while this one may
 * still be at work. COMMENT needs no more rights than ALTER ROLE and holds the role until commit (PostgreSQL 18,
 * src/backend/commands/comment.c CommentObject); it takes away a comment on the role, such as PASSWORD_NOTE.
 */
function lockRoleSql(role: string): string {
  if (!ROLE_NAME.test(role)) throw new Error("refused: not a role name");
  return `COMMENT ON ROLE "${role}" IS NULL`;
}

/**
 * The comment on an optional role whose password a run has set. Only the superuser can see whether a role has one
 * (pg_authid), so a later run knows it by this. A role cannot change its own comment.
 */
const PASSWORD_NOTE = "The migration command set its password";

/** Takes away every setting a role has, for the whole server and for one database, and gives it the roster's. */
async function resetSettings(tx: SQL, role: string, settings: Readonly<Record<string, string>>): Promise<void> {
  if (!ROLE_NAME.test(role)) throw new Error("refused: not a role name");
  const databases = await tx<{ name: string }[]>`
    SELECT pg_catalog.quote_ident(d.datname) AS name FROM pg_catalog.pg_db_role_setting s
      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase JOIN pg_catalog.pg_roles r ON r.oid = s.setrole
     WHERE r.rolname = ${role}`;
  for (const { name } of databases) await tx.unsafe(`ALTER ROLE "${role}" IN DATABASE ${name} RESET ALL`);
  await tx.unsafe(`ALTER ROLE "${role}" RESET ALL`);
  // The names and values are this file's own.
  for (const [name, value] of Object.entries(settings))
    await tx.unsafe(`ALTER ROLE "${role}" SET ${name} = '${value}'`);
}

/**
 * Lets only the roster into the database `tx` is on, as the migrations did: loading a backup into a new database brings
 * their rows and not these rights. Logins let in by hand keep theirs. For the database's owner.
 */
async function letIn(tx: SQL, roles: readonly string[]): Promise<void> {
  const [database] = await tx<{ name: string }[]>`SELECT pg_catalog.quote_ident(pg_catalog.current_database()) AS name`;
  await tx.unsafe(`REVOKE ALL ON DATABASE ${database?.name} FROM PUBLIC`);
  await tx.unsafe(`GRANT CONNECT ON DATABASE ${database?.name} TO ${roles.map((role) => `"${role}"`).join(", ")}`);
}

/** What a deployment says about an optional password. One newline is an empty file too, as an editor leaves it. */
function fileState(path: string): "absent" | "empty" | "filled" {
  if (!existsSync(path)) return "absent";
  return readFileSync(path, "utf8").trim() === "" ? "empty" : "filled";
}

/** Reads every password file first, through the reader the services use (`secretFile`), so both see the same bytes. */
function readPasswords(roles: readonly RosterEntry[], dir: string): Map<string, Secret> | PasswordSyncResult {
  const passwords = new Map<string, Secret>();
  for (const role of roles) {
    const key = `PG_${role.name.toUpperCase()}_PASSWORD`;
    let secret: Secret;
    try {
      const cfg = loadConfig(defineConfig({ [key]: secretFile({ minBytes: 16 }) }), {
        [`${key}_FILE`]: join(dir, role.passwordFrom),
      });
      secret = cfg[key] as Secret;
    } catch {
      return { ok: false, reason: "secret_unreadable", role: role.name };
    }
    if (!PRINTABLE_ASCII.test(secret.reveal())) return { ok: false, reason: "secret_not_ascii", role: role.name };
    passwords.set(role.name, secret);
  }
  return passwords;
}

/**
 * Sets every roster password and the settings beside it, and takes the password from an optional role whose file is
 * empty, all or none: the roster is checked, every file read and every role found before the first ALTER ROLE, and the
 * statements run in one transaction, which also lets the roster, and nobody else by default, into the database. A second run at the same moment waits for this one.
 */
export async function syncRolePasswords(options: PasswordSyncOptions): Promise<PasswordSyncResult> {
  const roster = options.roster ?? ROSTER;
  const invalid = roster.find((r) => !ROLE_NAME.test(r.name) || !PASSWORD_FILE.test(r.passwordFrom));
  if (invalid) return { ok: false, reason: "roster_invalid", role: invalid.name };
  const optional = new Map(
    roster.filter((r) => r.optional).map((r) => [r.name, fileState(join(options.secretsDir, r.passwordFrom))]),
  );
  const roles = roster.filter((r) => (optional.get(r.name) ?? "filled") === "filled");
  const passwords = readPasswords(roles, options.secretsDir);
  if (!(passwords instanceof Map)) return passwords;
  const without = roster.filter((r) => !roles.includes(r)).map((r) => r.name);

  try {
    return await options.session.begin(async (tx): Promise<PasswordSyncResult> => {
      await tx.unsafe(`SET LOCAL lock_timeout = '${LOCK_WAIT}'`);
      const names = roles.map((role) => role.name);
      const found = await tx<{ rolname: string }[]>`
        SELECT rolname FROM pg_catalog.pg_roles WHERE rolname IN ${tx([...names, ...without])}`;
      const present = new Set(found.map((row) => row.rolname));
      const absent = names.find((name) => !present.has(name));
      if (absent) return { ok: false, reason: "role_absent", role: absent };
      // In one order everywhere, so two runs with other rosters never wait for each other in a circle. The optional ones
      // come last: their comments are read once no other run is at work, and the lock takes them away.
      const emptied = without.filter((name) => present.has(name));
      const all = [...names, ...emptied].toSorted();
      for (const name of all.filter((role) => !optional.has(role))) await tx.unsafe(lockRoleSql(name));
      const noted = await tx<{ name: string }[]>`
        SELECT rolname AS name FROM pg_catalog.pg_roles
         WHERE rolname IN ${tx(roster.map((role) => role.name))}
           AND pg_catalog.shobj_description(oid, 'pg_authid') = ${PASSWORD_NOTE}`;
      const missing = noted.find(({ name }) => optional.get(name) === "absent");
      if (missing) return { ok: false, reason: "password_file_missing", role: missing.name };
      for (const name of all.filter((role) => optional.has(role))) await tx.unsafe(lockRoleSql(name));
      for (const { name, settings = {} } of roster) if (present.has(name)) await resetSettings(tx, name, settings);
      await letIn(tx, [...names, ...emptied]);
      // Sessions already open stay.
      for (const name of emptied) await tx.unsafe(`ALTER ROLE "${name}" PASSWORD NULL`);
      for (const name of names) {
        await tx.unsafe(alterRolePasswordSql(name, scramVerifier((passwords.get(name) as Secret).reveal())));
        if (optional.has(name)) await tx.unsafe(`COMMENT ON ROLE "${name}" IS '${PASSWORD_NOTE}'`);
      }
      return { ok: true, roles: names };
    });
  } catch (error) {
    const sqlstate = sqlstateOf(error);
    return sqlstate === undefined ? { ok: false, reason: "database" } : { ok: false, reason: "database", sqlstate };
  }
}
