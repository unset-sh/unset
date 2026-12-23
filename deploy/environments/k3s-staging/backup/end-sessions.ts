// Ends every sign-in and access that a restored volume of the PDS or the group host holds, before it starts:
// `bun end-sessions.ts <volume> <pds|group-host>`. The backup may hold a session, an app's grant or an app password its
// owner has ended since, and nothing says which, so none is kept. Passwords and accounts stay (README says what else).
// The lists are the tables of the pinned versions (../../../services/atproto/kubernetes.yaml): PDS 0.6.0
// `account-manager/db/schema`, and the group host's own. One that is missing stops the restore: the version is another.
import { Database } from "bun:sqlite";
import { join } from "node:path";

const ENDED: Readonly<Record<string, readonly string[]>> = {
  pds: [
    ...["used_refresh_token", "token", "refresh_token", "authorization_request", "authorized_client"],
    ...["account_device", "device", "email_token", "app_password"],
  ],
  "group-host": [
    ...["oauth_request", "oauth_token", "app_password", "console_login", "console_request"],
    ...["assistant_request", "assistant_grant", "grant_delegation", "issued_credential", "move_session"],
  ],
};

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
      for (const table of tables) ended += database.run(`DELETE FROM "${table}"`).changes;
    })();
    found += 1;
  } finally {
    database.close();
  }
}
if (found !== 1) throw new Error(`${String(found)} databases of ${service} with sign-ins, where there is one`);
process.stdout.write(`${service}: ${String(ended)} sessions, grants and app passwords ended\n`);
