-- phase: expand
-- A member's chat account is drawn with their unset.sh account (private chat design, API), so others can send them a
-- message request before they ever open chat. A trigger on auth.account inserts the pending app.chat_account row in
-- the same transaction as Better Auth's insert (atproto-plugin.ts createOAuthUser), and touches nothing outside this
-- database, so chat being down cannot fail or slow a sign-up. The API then makes the Matrix user and marks the row
-- ready, right after the sign-in and again from the hourly session sweep (domains/chat/account.ts
-- createChatAccountMaker). Members from before this migration get their row from their first chat ticket, as before.
-- The localpart is drawn as newLocalpart draws it: random bytes, each below 252 taken mod 36. The bytes are sha256 of
-- two gen_random_uuid() values, the server's strong random source, hashed so the UUIDs' fixed version bits go.
-- Security definer, as the owner: backend_auth inserts accounts but cannot see `app`. An empty search_path (pg_catalog
-- is still searched first) and a qualified table, so the caller's path cannot redirect the insert.
CREATE FUNCTION app.draw_chat_account() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  alphabet constant text := 'abcdefghijklmnopqrstuvwxyz0123456789';
  drawn text := '';
  bytes bytea;
  byte int;
BEGIN
  WHILE length(drawn) < 24 LOOP
    bytes := sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid()));
    FOR i IN 0..31 LOOP
      byte := get_byte(bytes, i);
      IF byte < 252 AND length(drawn) < 24 THEN
        drawn := drawn || substr(alphabet, byte % 36 + 1, 1);
      END IF;
    END LOOP;
  END LOOP;
  INSERT INTO app.chat_account (did, localpart) VALUES (NEW."accountId", drawn) ON CONFLICT (did) DO NOTHING;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.draw_chat_account() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER chat_account_drawn AFTER INSERT ON auth.account
  FOR EACH ROW EXECUTE FUNCTION app.draw_chat_account();
