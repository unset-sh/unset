// `bun packages/db/src/migrate-cli.ts`: the one command that applies the migrations. It runs once, holding only the
// `migrator` credentials, asks nothing and ends, so Compose runs it as a one-shot service and Kubernetes as a Job.
// Exit 0 ok, 1 error, 2 an applied migration was edited, 3 a pending migration does not follow the applied ones; a
// configuration problem exits 78 (bootOrExit). After the migrations, and never when they fail, it sets the runtime
// roles' passwords from their secret files in /run/secrets (roles.ts); a password failure exits 1.
import { bootOrExit, connectionOf, defineConfig, oneOf, postgresFields, str } from "@unset-sh/server-kit";
import { MIGRATIONS, type MigrateFailure, type MigrateOptions, migrate } from "./migrate.ts";
import { createMigrateLogger } from "./migrate-log.ts";
import { type PasswordSyncResult, syncRolePasswords } from "./roles.ts";

/**
 * Where Compose mounts secrets. A constant, not configuration: an environment change must not point the password reader
 * at another folder.
 */
const ROLE_PASSWORDS_DIR = "/run/secrets";

export const migrateConfig = defineConfig({
  UNSET_ENV: oneOf(["dev", "test", "prod"]),
  UNSET_COMMIT: str({ pattern: /[0-9a-f]{40}/ }),
  ...postgresFields(),
});

/** One line naming the fixed reason and the migration file and line; never a secret or a driver message. */
function describe(failure: MigrateFailure): string {
  const { reason, file, line } = failure;
  return `unset-migrate: ${reason}${file ? ` in ${file}` : ""}${line ? ` line ${line}` : ""}\n`;
}

/** One line naming the fixed reason and the roster role; never a password or a driver message. */
function describePasswords(result: Exclude<PasswordSyncResult, { ok: true }>): string {
  const { reason, role, sqlstate } = result;
  return `unset-migrate: password sync ${reason}${role ? ` for ${role}` : ""}${sqlstate ? ` (${sqlstate})` : ""}\n`;
}

/** The whole command: applies the migrations, then sets the role passwords under the same lock. Returns the exit code. */
export async function runCommand(options: MigrateOptions & { readonly passwordsDir: string }): Promise<number> {
  let passwords: PasswordSyncResult | undefined;
  const result = await migrate({
    ...options,
    beforeUnlock: async () => {
      passwords = await syncRolePasswords({ connection: options.connection, secretsDir: options.passwordsDir });
    },
  });
  if (!result.ok) {
    process.stderr.write(describe(result));
    return result.exit;
  }
  if (!passwords?.ok) {
    if (passwords !== undefined) process.stderr.write(describePasswords(passwords));
    return 1;
  }
  options.log.info("migrate.passwords_set", { count: passwords.roles.length });
  return 0;
}

if (import.meta.main) {
  const cfg = bootOrExit(migrateConfig);
  const log = createMigrateLogger({ service: "migrate", commit: cfg.UNSET_COMMIT, env: cfg.UNSET_ENV });
  const connection = connectionOf(cfg);
  process.exitCode = await runCommand({
    connection,
    ...MIGRATIONS,
    checkQueryFiles: false,
    log,
    passwordsDir: ROLE_PASSWORDS_DIR,
  });
}
