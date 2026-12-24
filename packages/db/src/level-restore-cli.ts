// `bun packages/db/src/level-restore-cli.ts <database|none>`: after a restore from a backup and before the API starts,
// keeps members' pages and cards to the stricter of two things: what their restored PDS says, and what the newest
// database that can still be read says. A PDS that was put back has each page at the level it had then, and nothing in
// it tells that its member closed it since. `<database>` is the one the restored one replaces, on the same server;
// `none` when that is lost, and then the restored one's own levels hold. The public index is emptied of what the
// network has, and search engines get only the pages that were open to them in both.
// It runs with the `migrator` credentials, as the migrations do, and may run again.
// Exit 0 done, 1 not done; a configuration problem exits 78 (bootOrExit).
import type { SQL } from "bun";
import { bootOrExit, connectionOf } from "@unset-sh/server-kit";
import { sortedTables, UnsortedTables } from "./access-restore-cli.ts";
import { migrateConfig } from "./migrate-cli.ts";
import { connect } from "./migrate.ts";

/**
 * What a restore does with each table of the public index. It comes back as it was at the backup, and an account or a page
 * closed since would be shown until Tap has read it again. So what the network has goes: the API asks the member's own
 * PDS for what the index lacks, and whether the account is active (apps/api libs/atproto/public-profile.ts). What only
 * the index knows, and what closes, stays.
 */
export const INDEX: Readonly<Record<string, string>> = {
  "appview.record": "emptied: Tap sends every record again",
  "appview.account":
    "emptied of active accounts, which Tap reports again; an inactive one stays closed until its PDS says otherwise",
  "appview.comparison": "kept: how far the daily comparison has come",
  "appview.comparison_pass": "kept: when the last comparison of everyone ended",
  "appview.comparison_due": "kept: accounts whose records wait to be confirmed",
  "appview.deletion": "kept: each repo's last delete, without which a late event brings a deleted record back",
  "appview.left_repo": "kept: whose repo Tap must let go of, or follow again",
  "appview.page_change": "kept: pages that are still to be read",
  "appview.reader_turn": "kept: whose turn it is to write, which only counts up",
};

/** The levels from the strictest on, as packages/authz visibility.ts has them; one it does not know counts as strictest. */
const LEVELS = "owner-only only-me chosen friends followers signed-in public";

/**
 * Does all of it or nothing, with the rows the API keeps for a change to fewer people (app.page_narrowing): readers take
 * the stricter of such a row and the record. Those of `newest` are taken over, so a card closed since stays hidden in its
 * older versions. A page that is not public there is held at that level, or at that of an unfinished change when that is
 * stricter. Whatever holds a page is a `conflict`, which only its member ends, by choosing again: no change goes on by
 * itself. No level counts until the member's record has been read again.
 */
export const holdLevels = async (restored: SQL, newest: SQL): Promise<{ readonly pages: number }> => {
  const rows = (await newest`
    SELECT coalesce(jsonb_agg(to_jsonb(n)), '[]') AS rows FROM app.page_narrowing n
     WHERE NOT EXISTS (SELECT 1 FROM app.account_leaving l WHERE l.did = n.did)`) as { rows: unknown }[];
  // As the API holds a page: one with no level, or one that was not confirmed, is its owner's alone.
  const levels = (await newest`
    SELECT coalesce(jsonb_agg(jsonb_build_object('did', did, 'level', level)), '[]') AS rows
      FROM (SELECT m.did, CASE WHEN l.verified THEN l.visibility ELSE 'owner-only' END AS level
              FROM app.member m LEFT JOIN app.profile_level l ON l.did = m.did
             WHERE NOT EXISTS (SELECT 1 FROM app.account_leaving g WHERE g.did = m.did)) AS page
     WHERE level <> 'public'`) as { rows: unknown }[];
  const known = (await newest`
    SELECT coalesce(jsonb_agg(did), '[]') AS rows
      FROM (SELECT did FROM app.member UNION SELECT did FROM app.account_leaving) AS each`) as { rows: unknown }[];
  // A lost database cannot say who has withdrawn since.
  const listed = (
    newest === restored
      ? [{ rows: [] }]
      : await newest`
    SELECT coalesce(jsonb_agg(jsonb_build_object('did', did, 'engines', search_engines, 'ai', ai_search)), '[]') AS rows
      FROM app.discoverability`
  ) as { rows: unknown }[];
  return await restored.begin(async (tx) => {
    await sortedTables(tx, "appview", Object.keys(INDEX));
    await tx`DELETE FROM appview.record`;
    await tx`DELETE FROM appview.account WHERE active`;
    await tx`
      UPDATE app.discoverability AS here
         SET search_engines = here.search_engines AND coalesce(there.engines, false),
             ai_search = here.ai_search AND coalesce(there.ai, false)
        FROM app.discoverability AS each
        LEFT JOIN jsonb_to_recordset(${listed[0]?.rows}::jsonb) AS there (did text, engines boolean, ai boolean)
          ON there.did = each.did
       WHERE here.did = each.did`;
    await tx`DELETE FROM app.discoverability WHERE NOT search_engines AND NOT ai_search`;
    await tx`
      INSERT INTO app.page_narrowing AS held
      SELECT * FROM jsonb_populate_recordset(NULL::app.page_narrowing, ${rows[0]?.rows}::jsonb)
      ON CONFLICT (did, card) DO UPDATE
        SET level = excluded.level, own_level = excluded.own_level, with_page = excluded.with_page,
            version = excluded.version, state = excluded.state, source_cid = excluded.source_cid, rev = excluded.rev,
            due_at = excluded.due_at, attempts = excluded.attempts`;
    await tx`
      INSERT INTO app.page_narrowing AS held (did, card, level, state, due_at)
      SELECT did, '', level, 'conflict', now()
        FROM jsonb_to_recordset(${levels[0]?.rows}::jsonb) AS page (did text, level text)
      ON CONFLICT (did, card) DO UPDATE
        SET level = CASE WHEN held.state <> 'finished'
              AND coalesce(array_position(string_to_array(${LEVELS}, ' '), held.level), 0)
                < coalesce(array_position(string_to_array(${LEVELS}, ' '), excluded.level), 0)
            THEN held.level ELSE excluded.level END,
          own_level = NULL, state = 'conflict', version = pg_catalog.gen_random_uuid()`;
    // Whom `newest` never knew, as on a new server, is held by the level the backup has for them.
    await tx`
      INSERT INTO app.page_narrowing (did, card, level, state, due_at)
      SELECT m.did, '', CASE WHEN l.verified THEN l.visibility ELSE 'owner-only' END, 'conflict', now()
        FROM app.member m LEFT JOIN app.profile_level l ON l.did = m.did
       WHERE (l.verified AND l.visibility = 'public') IS NOT TRUE
         AND NOT EXISTS (SELECT 1 FROM app.account_leaving g WHERE g.did = m.did)
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(${known[0]?.rows}::jsonb) AS k(did) WHERE k.did = m.did)
      ON CONFLICT (did, card) DO NOTHING`;
    await tx`
      UPDATE app.page_narrowing SET own_level = NULL, state = 'conflict', version = pg_catalog.gen_random_uuid()
       WHERE card = '' AND state IN ('moving', 'settling')`;
    await tx`UPDATE app.profile_level SET verified = false WHERE verified`;
    const [held] = (await tx`
      SELECT count(*)::int AS pages FROM app.page_narrowing WHERE card = '' AND state <> 'finished'`) as {
      pages: number;
    }[];
    return { pages: held?.pages ?? 0 };
  });
};

if (import.meta.main) {
  const from = process.argv[2] ?? "";
  if (!/^[a-z][a-z0-9_]*$/.test(from)) {
    process.stderr.write("level-restore: name the database that was in use before, or none\n");
    process.exit(1);
  }
  const connection = connectionOf(bootOrExit(migrateConfig));
  const restored = await connect(connection, "level-restore");
  const newest = from === "none" ? restored : await connect({ ...connection, database: from }, "level-restore");
  if (restored === null || newest === null) {
    process.stderr.write("level-restore: not done; a database cannot be reached\n");
    process.exit(1);
  }
  try {
    const { pages } = await holdLevels(restored, newest);
    process.stdout.write(`${pages} pages stay closed as they were until their members choose again\n`);
  } catch (error) {
    const why = error instanceof UnsortedTables ? `; ${error.message}` : "";
    process.stderr.write(`level-restore: not done${why}; run it again before the API starts\n`);
    process.exitCode = 1;
  } finally {
    await restored.close();
    if (newest !== restored) await newest.close();
  }
}
