// `bun packages/db/src/access-restore-cli.ts`: after a restore from a backup and before anything serves, ends every
// sign-in and every access the database holds. The backup may hold a session its member has ended since, a confirmation
// used since and an agent disconnected since, and nothing says which, so none is kept: members sign in again and connect
// their agents again. That a member's deletion has begun is kept, and permits nothing. Plugins have a step of their own (plugin-restore-cli.ts).
// It runs once with the `migrator` credentials, as the migrations do, and may run again.
// Exit 0 done, 1 not done; a configuration problem exits 78 (bootOrExit).
import type { SQL } from "bun";
import { bootOrExit, connectionOf } from "@unset-sh/server-kit";
import { migrateConfig } from "./migrate-cli.ts";
import { connect } from "./migrate.ts";

/**
 * What is emptied, what refers to another before it. A session's end is also queued for the chat door by the trigger on
 * `auth.session`. With `auth.verification` goes every sign-in under way, code and confirmation, all but what
 * `keepDeletions` keeps.
 */
export const ENDED = [
  "auth.oauthAccessToken",
  "auth.oauthRefreshToken",
  "auth.oauthConsent",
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

/**
 * What lets nobody in and gives nobody access, or what a backup cannot settle: the K3s README names those. What is still
 * to be ended at another server (`app.group_grant_end`, `app.replaced_grant`) stays, so that it is. So do an account,
 * its passkeys and second factor, which members sign in again with.
 */
export const STAYS: readonly string[] = [
  "app.access_ended app.chat_account app.chat_jti app.chat_session_end app.discoverability app.erased_member",
  "app.erasure_pending app.graph_due app.group_grant_end app.member_trust app.notification app.notification_account_seen",
  "app.notification_choices app.notification_event app.notification_session_seen app.page_narrowing app.page_unpublished",
  "app.picture_hash app.plugin_deletion app.plugin_installation app.plugin_restore app.plugin_switch app.profile_level",
  "app.replaced_grant app.work_lease auth.account auth.jwks auth.oauthClient auth.oauthClientAssertion",
  "auth.oauthClientResource auth.oauthResource auth.passkey auth.twoFactor auth.user door.jti door.passkey door.prf_salt",
  "door.retired_passkey",
].flatMap((line) => line.split(" "));

/** The tables of `schemas`; throws when one is not among `known`: a newer release made it, and what it opens nobody said. */
export async function sortedTables(tx: SQL, schemas: string, known: readonly string[]): Promise<ReadonlySet<string>> {
  const rows = (await tx`
    SELECT schemaname || '.' || tablename AS name FROM pg_tables
     WHERE schemaname = ANY(string_to_array(${schemas}, ' '))`) as { name: string }[];
  const names = new Set(rows.map(({ name }) => name));
  const unknown = [...names].filter((name) => !known.includes(name));
  if (unknown.length > 0) throw new UnsortedTables(unknown);
  return names;
}
export class UnsortedTables extends Error {
  constructor(tables: readonly string[]) {
    super(`tables this release does not know: ${tables.join(", ")}`);
  }
}

/**
 * Has the grants that are about to go ended at the servers that gave them: they wait as they are stored, for the API's
 * own passes (libs/postgres/replaced-grants.ts, group-grant-ends.ts). What waited at the backup gets its whole time
 * again. A database from before a table or column has none of what it holds, and its grants just go.
 */
async function endElsewhere(tx: SQL): Promise<void> {
  const rows = (await tx`
    SELECT attrelid::regclass || '.' || attname AS name FROM pg_attribute
     WHERE attrelid IN (to_regclass('app.oauth_session'), to_regclass('app.replaced_grant'),
       to_regclass('app.group_grant'), to_regclass('app.group_grant_end')) AND attnum > 0 AND NOT attisdropped`) as {
    name: string;
  }[];
  const has = (...columns: string[]) => columns.every((column) => rows.some(({ name }) => name === column));
  if (has("app.replaced_grant.replaced_at")) await tx`UPDATE app.replaced_grant SET replaced_at = now()`;
  if (has("app.group_grant_end.attempts"))
    await tx`UPDATE app.group_grant_end SET expires_at = now() + interval '1 day', next_at = now(), attempts = 0`;
  if (has("app.oauth_session.jwe", "app.replaced_grant.stored_jwe"))
    await tx`
      INSERT INTO app.replaced_grant (id, did, stored_jwe)
      SELECT pg_catalog.gen_random_uuid(), did, jwe FROM app.oauth_session WHERE jwe IS NOT NULL`;
  if (has("app.group_grant.jwe", "app.group_grant_end.sealed_as"))
    await tx`
      INSERT INTO app.group_grant_end (id, jwe, sealed_as, expires_at)
      SELECT pg_catalog.gen_random_uuid(), jwe, key, now() + interval '1 day' FROM app.group_grant WHERE jwe IS NOT NULL`;
}

/**
 * Empties `auth.verification` but for two notes on a member's deletion, which are no proof of anything: that it has begun
 * (apps/api libs/auth/deletion-requests.ts `begunValue`, better-auth.ts `deletionRequestKey`) and that records stayed on
 * a server (`recordsLeftKey`). Without them a member whose records are half gone would hear of none of it. A begun one is
 * written as `confirmed`, which takes a new confirmation to go on: whether its request was cancelled since, or the ways
 * to confirm changed, the backup cannot say.
 */
async function keepDeletions(tx: SQL): Promise<void> {
  await tx`
    DELETE FROM auth.verification
     WHERE NOT (starts_with(identifier, 'records-left:')
       OR starts_with(identifier, 'account-delete-request:') AND split_part(value, ' ', 3) = 'begun')`;
  await tx`
    UPDATE auth.verification
       SET value = concat_ws(' ', split_part(value, ' ', 1), split_part(value, ' ', 2), 'begun', split_part(value, ' ', 4),
         'confirmed')
     WHERE starts_with(identifier, 'account-delete-request:')`;
}

/** Does all of it or nothing. Answers how many sessions and how many agents' consents ended. */
export const endAccess = (client: SQL): Promise<{ readonly sessions: number; readonly consents: number }> =>
  client.begin(async (tx) => {
    const there = await sortedTables(tx, "app auth door", [...ENDED, ...STAYS]);
    await endElsewhere(tx);
    const ended = new Map<string, number>();
    for (const table of ENDED) {
      if (!there.has(table)) continue;
      if (table === "auth.verification") {
        await keepDeletions(tx);
        continue;
      }
      const { count } = (await tx`DELETE FROM ${tx(table)}`) as { count: number };
      ended.set(table, count);
    }
    return { sessions: ended.get("auth.session") ?? 0, consents: ended.get("auth.oauthConsent") ?? 0 };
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
  } catch (error) {
    const why = error instanceof UnsortedTables ? `; ${error.message}` : "";
    process.stderr.write(`access-restore: not done${why}; run it again before anything serves\n`);
    process.exitCode = 1;
  } finally {
    await client.close();
  }
}
