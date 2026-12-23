-- The database part of the staging reset (README.md): every member's sign-in and rows go; chat's, the deleted members'
-- list and the communities' stored access stay. reset.sh runs it with `psql -v end=COMMIT`, or `-v end=ROLLBACK` to count
-- only; without either it fails and changes nothing. Prints table names and numbers only. One transaction: a check that
-- fails undoes everything.
--
-- It is for the release before the move only. A table it does not name stops it, so it refuses a database that a later
-- release has migrated.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL search_path = '';

-- `goes` is emptied, in the order of `turn`. `stays` may not change by a row, except as `may` says.
CREATE TEMPORARY TABLE plan (relation text PRIMARY KEY, goes boolean NOT NULL, turn integer, may text) ON COMMIT DROP;
INSERT INTO plan (relation, goes, turn, may) VALUES
  -- Deleted, never truncated: the trigger on each session signs that browser out of chat.
  ('auth.session', true, 1, NULL),
  ('auth."oauthAccessToken"', true, 2, NULL),
  ('auth."oauthRefreshToken"', true, 3, NULL),
  ('auth."oauthConsent"', true, 4, NULL),
  ('auth.passkey', true, 5, NULL),
  ('auth."twoFactor"', true, 6, NULL),
  ('auth.account', true, 7, NULL),
  ('auth."user"', true, 8, NULL),
  ('auth.verification', true, 9, NULL),
  ('app.oauth_session', true, 10, NULL),
  ('app.oauth_state', true, 11, NULL),
  ('app.discoverability', true, 12, NULL),
  ('app.graph_due', true, 13, NULL),
  ('app.member_trust', true, 14, NULL),
  ('app.notification', true, 15, NULL),
  ('app.notification_account_seen', true, 16, NULL),
  ('app.notification_session_seen', true, 17, NULL),
  ('app.plugin_installation', true, 18, NULL),
  ('appview.account', true, 19, NULL),
  ('appview.page_change', true, 20, NULL),
  ('appview.record', true, 21, NULL),
  ('app.chat_account', false, NULL, NULL),
  ('app.chat_jti', false, NULL, NULL),
  ('app.chat_session_end', false, NULL, 'grow: one row for each session that ended'),
  ('app.erased_member', false, NULL, NULL),
  ('app.erasure_pending', false, NULL, NULL),
  ('app.group_grant', false, NULL, NULL),
  ('auth.jwks', false, NULL, NULL),
  ('auth."oauthClient"', false, NULL, 'lose the clients a member owned'),
  ('auth."oauthClientAssertion"', false, NULL, NULL),
  ('auth."oauthClientResource"', false, NULL, 'lose what belonged to those clients'),
  ('auth."oauthResource"', false, NULL, NULL),
  ('door.browser', false, NULL, NULL),
  ('door.chat_setup', false, NULL, NULL),
  ('door.jti', false, NULL, NULL),
  ('door.passkey', false, NULL, NULL),
  ('door.passkey_challenge', false, NULL, NULL),
  ('door.prf_salt', false, NULL, NULL),
  ('door.push', false, NULL, NULL),
  ('door.retired_challenge', false, NULL, NULL),
  ('door.retired_passkey', false, NULL, NULL),
  ('evidence.access', false, NULL, NULL),
  ('evidence.package', false, NULL, NULL),
  ('drizzle.__drizzle_migrations', false, NULL, NULL);

CREATE TEMPORARY TABLE looked (relation text, at text, held bigint, print text) ON COMMIT DROP;

DO $$
DECLARE
  item record;
  unknown text;
  held bigint;
  print text;
BEGIN
  SELECT string_agg(format('%I.%I', n.nspname, c.relname), ', ' ORDER BY 1) INTO unknown
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
     AND n.nspname NOT LIKE 'pg\_%'
     AND NOT EXISTS (SELECT 1 FROM pg_temp.plan p WHERE to_regclass(p.relation) = c.oid);
  IF unknown IS NOT NULL THEN
    RAISE EXCEPTION 'refused: tables this reset does not know: %', unknown;
  END IF;
  SELECT string_agg(relation, ', ') INTO unknown FROM pg_temp.plan WHERE to_regclass(relation) IS NULL;
  IF unknown IS NOT NULL THEN
    RAISE EXCEPTION 'refused: tables this reset expects are missing: %', unknown;
  END IF;

  -- Nothing may write between the first look and the last.
  FOR item IN SELECT relation FROM pg_temp.plan ORDER BY relation LOOP
    EXECUTE format('LOCK TABLE %s IN SHARE ROW EXCLUSIVE MODE', item.relation);
  END LOOP;
  SELECT count(*) INTO held FROM app.erasure_pending;
  IF held > 0 THEN
    RAISE EXCEPTION 'refused: % deletions a member asked for are not finished', held;
  END IF;

  FOR item IN SELECT * FROM pg_temp.plan LOOP
    EXECUTE format('SELECT count(*), md5(string_agg(md5(t::text), '''' ORDER BY md5(t::text))) FROM %s t', item.relation)
      INTO held, print;
    INSERT INTO pg_temp.looked VALUES (item.relation, 'before', held, print);
  END LOOP;
  CREATE TEMPORARY TABLE ending ON COMMIT DROP AS SELECT id FROM auth.session;

  FOR item IN SELECT * FROM pg_temp.plan WHERE goes ORDER BY turn LOOP
    EXECUTE format('DELETE FROM %s', item.relation);
  END LOOP;

  FOR item IN SELECT * FROM pg_temp.plan LOOP
    EXECUTE format('SELECT count(*), md5(string_agg(md5(t::text), '''' ORDER BY md5(t::text))) FROM %s t', item.relation)
      INTO held, print;
    INSERT INTO pg_temp.looked VALUES (item.relation, 'after', held, print);
  END LOOP;
  SELECT string_agg(p.relation, ', ') INTO unknown
    FROM pg_temp.plan p JOIN pg_temp.looked l ON l.relation = p.relation AND l.at = 'after'
   WHERE p.goes AND l.held > 0;
  IF unknown IS NOT NULL THEN
    RAISE EXCEPTION 'undone: not empty: %', unknown;
  END IF;
  SELECT string_agg(p.relation, ', ') INTO unknown
    FROM pg_temp.plan p
    JOIN pg_temp.looked b ON b.relation = p.relation AND b.at = 'before'
    JOIN pg_temp.looked a ON a.relation = p.relation AND a.at = 'after'
   WHERE NOT p.goes AND p.may IS NULL AND (a.held, a.print) IS DISTINCT FROM (b.held, b.print);
  IF unknown IS NOT NULL THEN
    RAISE EXCEPTION 'undone: must stay as it was and did not: %', unknown;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_temp.ending e WHERE NOT EXISTS (SELECT 1 FROM app.chat_session_end q WHERE q.session_id = e.id)) THEN
    RAISE EXCEPTION 'undone: a session ended without its sign-out from chat';
  END IF;
END $$;

SELECT p.relation AS "table", CASE WHEN p.goes THEN 'emptied' ELSE 'kept' END AS what, b.held AS before, a.held AS after,
       coalesce('may ' || p.may, '') AS note
  FROM pg_temp.plan p
  JOIN pg_temp.looked b ON b.relation = p.relation AND b.at = 'before'
  JOIN pg_temp.looked a ON a.relation = p.relation AND a.at = 'after'
 ORDER BY NOT p.goes, p.turn, p.relation;

:end;
