// Test support for the Docker check of the backup: what the owner of the app's database does there. It migrates it, and
// ends everybody's access after a restore.
import { endAccess } from "@unset-sh/db/access-restore";
import { connect, MIGRATIONS } from "@unset-sh/db/migrate";
import { runCommand } from "@unset-sh/db/migrate-cli";
import { createMigrateLogger } from "@unset-sh/db/migrate-log";

type Connection = Parameters<typeof connect>[0];

/** The exit code of the migration as its Job runs it; `passwordsDir` holds the roles' passwords. */
export const migrateAsOwner = (connection: Connection, passwordsDir: string): Promise<number> =>
  runCommand({
    connection,
    ...MIGRATIONS,
    checkQueryFiles: false,
    log: createMigrateLogger({ service: "migrate", commit: "a".repeat(40), env: "test" }),
    passwordsDir,
  });

export async function endAccessAsOwner(connection: Connection): Promise<void> {
  const owner = await connect(connection, "check");
  if (owner === null) throw new Error("no connection");
  await endAccess(owner).finally(() => owner.close());
}
