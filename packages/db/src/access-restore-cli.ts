// `bun packages/db/src/access-restore-cli.ts`: after a restore from a backup and before anything serves, ends every
// sign-in and every access the database holds. The backup may hold a session its member has ended since, a confirmation
// used since and an agent disconnected since, and nothing says which, so none is kept: members sign in again and connect
// their agents again. Plugins have a step of their own (plugin-restore-cli.ts).
// It runs once with the `migrator` credentials, as the migrations do, and may run again.
// Exit 0 done, 1 not done; a configuration problem exits 78 (bootOrExit).
import type { SQL } from "bun";
import { bootOrExit, connectionOf } from "@unset-sh/server-kit";
import { migrateConfig } from "./migrate-cli.ts";
import { connect } from "./migrate.ts";

/**
 * What is emptied, what refers to another before it. A session's end is also queued for the chat door by the trigger on
 * `auth.session`. What is still to be revoked at another server (`app.group_grant_end`) stays, so that it is.
 */
export const ENDED = [
  'auth."oauthAccessToken"',
  'auth."oauthRefreshToken"',
  'auth."oauthConsent"',
  "auth.verification",
  "auth.session",
  "app.oauth_state",
  "app.oauth_session",
  "app.group_grant",
  "door.chat_setup",
  "door.push",
  "door.retired_challenge",
  "door.passkey_challenge",
  "door.browser",
] as const;

/** Does all of it or nothing. Answers how many sessions and how many agents' consents ended. */
export const endAccess = (client: SQL): Promise<{ readonly sessions: number; readonly consents: number }> =>
  client.begin(async (tx) => {
    const ended = new Map<string, number>();
    for (const table of ENDED) {
      const { count } = (await tx.unsafe(`DELETE FROM ${table}`)) as { count: number };
      ended.set(table, count);
    }
    return { sessions: ended.get("auth.session") ?? 0, consents: ended.get('auth."oauthConsent"') ?? 0 };
  });

if (import.meta.main) {
  const client = await connect(connectionOf(bootOrExit(migrateConfig)), "access-restore");
  if (client === null) {
    process.stderr.write("access-restore: not done; the database cannot be reached\n");
    process.exit(1);
  }
  try {
    const { sessions, consents } = await endAccess(client);
    process.stdout.write(`${sessions} sessions and ${consents} agents' consents ended; everyone signs in again\n`);
  } catch {
    process.stderr.write("access-restore: not done; run it again before anything serves\n");
    process.exitCode = 1;
  } finally {
    await client.close();
  }
}
