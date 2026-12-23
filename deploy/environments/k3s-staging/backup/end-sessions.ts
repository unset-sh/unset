// Ends every sign-in and access that a restored volume of the PDS or the group host holds, before it starts:
// `bun end-sessions.ts <volume> <pds|group-host>`. The backup may hold a session, an app's grant or an app password its
// owner has ended since, and nothing says which, so none is kept. Passwords and accounts stay (README says what else).
// The lists are the tables of the pinned versions (../../../services/atproto/kubernetes.yaml): PDS 0.6.0
// `account-manager/db/schema`, and group host 0.13.0 `crates/group-host/src/store.rs`. One that is missing stops the
// restore: the version is another. scripts/k3s-backup.test.ts fails when the manifest pins another version, and
// `bun run check:k3s-backup` runs this on both.
import { Database } from "bun:sqlite";
import { join } from "node:path";

const ENDED: Readonly<Record<string, readonly string[]>> = {
  pds: [
    ...["used_refresh_token", "token", "refresh_token", "authorization_request", "authorized_client"],
    ...["account_device", "device", "email_token", "app_password"],
  ],
  "group-host": [
    ...["oauth_request", "oauth_token", "app_password", "console_request", "mcp_request", "mcp_grant"],
    ...["grant_delegation", "issued_credential", "move_session", "migration_export"],
  ],
};

/** Where the group host 0.13.0 names a person: each column with a DID, or with a record's path or key that has one. */
const PEOPLE: Readonly<Record<string, string>> = {
  account_import: "founder",
  account_move: "mover",
  app_password: "member",
  console_logout: "did",
  deactivation: "by",
  founder: "did admitted_by",
  group_activity: "member",
  index_record: "did path",
  index_repo: "did",
  invite: "invitee by",
  invite_code: "created_by",
  invite_code_use: "used_by",
  issued_credential: "did",
  join_request: "did",
  mcp_grant: "member",
  mcp_request: "member",
  mod_event: "subject actor",
  mod_subject: "subject",
  mod_tag: "subject",
  move_session: "did",
  oauth_request: "member",
  oauth_token: "member",
  preference: "did",
  record: "did rkey",
  recovery_key: "added_by",
  space_grant: "did",
  space_op: "did path",
  space_record: "did path",
  space_record_blob: "did path",
  space_repo: "did",
  space_writer: "did",
};

/**
 * What the group host cannot forget by a missing row. Its console's cookie is signed and lasts 30 days: only a sign-out
 * noted for its owner, in milliseconds, ends the ones before it (console_login.rs, `session_of`). A credential for a
 * space is good until it expires unless it is revoked. So everyone the database names is signed out now, and every
 * credential it knows is revoked.
 */
function endSigned(database: Database): void {
  database.run(`INSERT OR IGNORE INTO revoked_credential (space, jti, expires_at)
    SELECT space, jti, expires_at FROM issued_credential`);
  const people = new Set<string>();
  for (const [table, columns] of Object.entries(PEOPLE))
    for (const column of columns.split(" "))
      for (const { text } of database
        .query(`SELECT DISTINCT "${column}" AS text FROM "${table}" WHERE "${column}" LIKE '%did:%'`)
        .iterate() as Iterable<{ text: string }>)
        for (const [did] of text.matchAll(/did:[a-z]+:[A-Za-z0-9._:%-]+/g))
          // A record's key has the port of a did:web as it is; the DID itself has it encoded.
          people.add(did.replace(/^(did:web:[^:]+):(\d+)$/, "$1%3A$2"));
  const signOut = database.query(
    "INSERT INTO console_logout (did, at) VALUES (?1, ?2) ON CONFLICT (did) DO UPDATE SET at = ?2",
  );
  for (const did of people) signOut.run(did, Date.now());
}

const [volume = "", service = ""] = process.argv.slice(2);
const tables = ENDED[service];
if (tables === undefined) throw new Error("neither pds nor group-host");
let ended = 0;
let found = 0;
for await (const path of new Bun.Glob("*.{sqlite,db}").scan({ cwd: volume, onlyFiles: true })) {
  const database = new Database(join(volume, path), { readwrite: true });
  try {
    const has = new Set(
      (database.query("SELECT name FROM sqlite_schema WHERE type = 'table'").all() as { name: string }[]).map(
        ({ name }) => name,
      ),
    );
    const here = tables.filter((table) => has.has(table));
    if (here.length === 0) continue;
    if (here.length < tables.length)
      throw new Error(`${service} has other tables than this knows; nothing was changed`);
    database.transaction(() => {
      if (service === "group-host") endSigned(database);
      for (const table of tables) ended += database.run(`DELETE FROM "${table}"`).changes;
    })();
    found += 1;
  } finally {
    database.close();
  }
}
if (found !== 1) throw new Error(`${String(found)} databases of ${service} with sign-ins, where there is one`);
process.stdout.write(`${service}: ${String(ended)} sessions, grants and app passwords ended\n`);
