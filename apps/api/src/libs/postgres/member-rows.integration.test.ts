// The rows erasure deletes (member-rows.ts) against real Postgres, connected as `backend`: one member's go, another's
// stay, and running it twice is harmless. The catalog check fails when a table in any schema gains a column that names
// a member (a DID, a user id or a session id) that erasure neither covers nor names as an exception. Evidence packages
// name no member by column and stay outside deletion by decision.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { createMemberRows } from "./member-rows.ts";
import { eraseRows } from "./test-erasure.ts";
import { createNotificationStore } from "./notification-store.ts";
import type { Pool } from "./pool.ts";
import { signUp } from "./test-account.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

let postgres: TestPostgres;
let database: string;
let backend: Pool;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  backend = await postgres.connectAs(database, "backend");
});
afterAll(() => postgres.stop());
beforeEach(() => postgres.empty(database));

const admin = (text: string) => postgres.sql(database, text);

/** One member's rows in every table erasure covers; the ids are synthetic. */
async function seed(letter: string) {
  const did = `did:plc:${letter.repeat(24)}` as Did;
  const [userId = ""] = await signUp(admin, did);
  const member = {
    userId,
    did,
    sessionIds: [crypto.randomUUID(), crypto.randomUUID()],
  };
  const localpart = letter.repeat(24);
  await admin(`
    INSERT INTO app.notification (user_id, reason) VALUES ('${member.userId}', 'sign_in');
    INSERT INTO app.notification_account_seen (user_id, seen_at) VALUES ('${member.userId}', now());
    INSERT INTO app.notification_event (user_id, event, reason) VALUES ('${member.userId}', '${"e".repeat(43)}', 'sign_in');
    INSERT INTO app.notification_choices (user_id, muted, muted_by)
      VALUES ('${member.userId}', '{plugin:hello}', ARRAY[gen_random_uuid()]);
    INSERT INTO app.notification_session_seen (session_id, seen_at)
      VALUES ('${member.sessionIds[0]}', now()), ('${member.sessionIds[1]}', now());
    INSERT INTO app.chat_account (did, localpart, state) VALUES ('${member.did}', '${localpart}', 'ready');
    INSERT INTO app.discoverability (did, search_engines, ai_search, updated_at) VALUES ('${member.did}', true, false, now());
    INSERT INTO app.member_trust (did, state, lifts_at) VALUES ('${member.did}', 'held', now());
    INSERT INTO app.plugin_installation (did, plugin, enabled, operations, updated_at)
      VALUES ('${member.did}', 'hello', true, '["sh.unset.plugin.profile.read"]', now());
    INSERT INTO app.plugin_deletion (did, space) VALUES ('${member.did}', 'hello:did:web:unset.sh');
    INSERT INTO app.profile_level (did, visibility, verified) VALUES ('${member.did}', 'public', true);
    INSERT INTO app.group_grant (key, group_did, member_did, sealed, client_kid, updated_at)
      VALUES ('did:plc:${"g".repeat(24)} ${member.did}', 'did:plc:${"g".repeat(24)}', '${member.did}', 's1.k1.AAAA', 'A', now());
    INSERT INTO app.page_narrowing (did, card, level, state, due_at) VALUES
      ('${member.did}', '', 'only-me', 'moving', now()), ('${member.did}', 'card', 'only-me', 'finished', now());
    INSERT INTO app.access_ended (actor, other, action, asked_at, state) VALUES
      ('${member.did}', 'did:plc:${"g".repeat(24)}', 'remove_chosen', now(), 'pending'),
      ('did:plc:${"g".repeat(24)}', '${member.did}', 'unfollow', now(), 'settling');
    INSERT INTO app.page_unpublished (did) VALUES ('${member.did}');
    INSERT INTO appview.page_change (did, due_at) VALUES ('${member.did}', now() + interval '1 hour');
    INSERT INTO appview.comparison_due (did, due_at) VALUES ('${member.did}', now() + interval '1 hour');
    INSERT INTO appview.deletion (did, rev) VALUES ('${member.did}', '3n3pfgfshrz2d');
    INSERT INTO appview.account (did, handle, active, status) VALUES ('${member.did}', '${letter}.test', true, 'active');
    INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
      VALUES ('${member.did}', 'sh.unset.actor.profile', 'self', 'bafy', '3n3pfgfshrz2d', '{}');
  `);
  return member;
}

const countsOf = async (member: Awaited<ReturnType<typeof seed>>) =>
  admin(`SELECT
    (SELECT count(*) FROM app.notification WHERE user_id = '${member.userId}'),
    (SELECT count(*) FROM app.notification_account_seen WHERE user_id = '${member.userId}'),
    (SELECT count(*) FROM app.notification_event WHERE user_id = '${member.userId}'),
    (SELECT count(*) FROM app.notification_choices WHERE user_id = '${member.userId}'),
    (SELECT count(*) FROM app.notification_session_seen
      WHERE session_id IN ('${member.sessionIds[0]}', '${member.sessionIds[1]}')),
    (SELECT count(*) FROM app.chat_account WHERE did = '${member.did}'),
    (SELECT count(*) FROM app.discoverability WHERE did = '${member.did}'),
    (SELECT count(*) FROM app.member_trust WHERE did = '${member.did}'),
    (SELECT count(*) FROM app.plugin_installation WHERE did = '${member.did}'),
    (SELECT count(*) FROM app.plugin_deletion WHERE did = '${member.did}'),
    (SELECT count(*) FROM app.profile_level WHERE did = '${member.did}'),
    (SELECT count(*) FROM app.group_grant WHERE member_did = '${member.did}'),
    (SELECT count(*) FROM app.page_narrowing WHERE did = '${member.did}'),
    (SELECT count(*) FROM app.access_ended WHERE '${member.did}' IN (actor, other)),
    (SELECT count(*) FROM app.page_unpublished WHERE did = '${member.did}'),
    (SELECT count(*) FROM appview.page_change WHERE did = '${member.did}'),
    (SELECT count(*) FROM appview.comparison_due WHERE did = '${member.did}'),
    (SELECT count(*) FROM appview.deletion WHERE did = '${member.did}'),
    (SELECT count(*) FROM appview.account WHERE did = '${member.did}'),
    (SELECT count(*) FROM appview.record WHERE did = '${member.did}')`);

describe("member rows", () => {
  test("forgets every row of one member and none of another's, and forgetting again is harmless", async () => {
    const [gone, kept] = [await seed("a"), await seed("b")];
    await eraseRows(backend, gone);
    await eraseRows(backend, gone);
    expect(await countsOf(gone)).toBe("0|0|0|0|0|0|0|0|0|0|0|0|0|0|0|0|0|0|0|0");
    expect(await countsOf(kept)).toBe("1|1|1|1|2|1|1|1|1|1|1|1|2|2|1|1|1|1|1|1");
    expect(await admin(`SELECT did FROM app.erased_member`)).toBe(gone.did);
  });

  test("nothing goes once the member signed in again, which took their erasure off the record", async () => {
    const back = await seed("i");
    const erasure = "2026-12-22 12:00:00.123456+00";
    await expect(createMemberRows(backend).forget({ ...back, erasure })).rejects.toThrow("not on record");
    // Nor for an erasure they asked for since: it is another one.
    await admin(`INSERT INTO app.erasure_pending (did, next_at) VALUES ('${back.did}', now())`);
    await expect(createMemberRows(backend).forget({ ...back, erasure })).rejects.toThrow("not on record");
    expect(await countsOf(back)).toBe("1|1|1|1|2|1|1|1|1|1|1|1|2|2|1|1|1|1|1|1");
  });

  test("what someone else took from them stays until that person's own lists say it, and what only waits for them goes", async () => {
    const [gone, other] = [await seed("k"), `did:plc:${"g".repeat(24)}`];
    await admin(`INSERT INTO app.access_ended (actor, other, action, asked_at, state) VALUES
      ('${other}', '${gone.did}', 'block', now(), 'pending'),
      ('${other}', '${gone.did}', 'end_friendship', now(), 'conflict'),
      ('${other}', '${gone.did}', 'admit_chosen', now(), 'stale'),
      ('${other}', '${gone.did}', 'admit_friends', now(), 'pending')`);
    await eraseRows(backend, gone);
    expect(
      await admin(`SELECT action FROM app.access_ended WHERE '${gone.did}' IN (actor, other) ORDER BY action`),
    ).toBe("admit_chosen\nblock\nend_friendship");
  });

  test("nothing goes while a community grant was stored since the erasure took the others, so that one is revoked too", async () => {
    const gone = await seed("j");
    const erasure = await admin(
      `INSERT INTO app.erasure_pending (did, next_at) VALUES ('${gone.did}', now()) RETURNING since::text`,
    );
    await expect(createMemberRows(backend).forget({ ...gone, erasure })).rejects.toThrow("community grant");
    expect(await countsOf(gone)).toBe("1|1|1|1|2|1|1|1|1|1|1|1|2|2|1|1|1|1|1|1");
  });

  test("other members' notifications naming the member by DID or handle go; others' and their own stay", async () => {
    const [gone, other] = [await seed("d"), await seed("e")];
    const kept = (await seed("f")).did;
    await admin(`
      INSERT INTO app.notification (user_id, reason, topic) VALUES
        ('${other.userId}', 'new_follower', '${gone.did}'),
        ('${other.userId}', 'friend_request', 'd.test'),
        ('${other.userId}', 'follow_request', '${kept}'),
        ('${other.userId}', 'chat_key_reset', 'd.test')`);
    await eraseRows(backend, gone);
    expect(
      await admin(`SELECT reason || ' ' || coalesce(topic, '-') FROM app.notification
        WHERE user_id = '${other.userId}' ORDER BY reason`),
    ).toBe(`chat_key_reset d.test\nfollow_request ${kept}\nsign_in -`);
  });

  test.each([
    "follow_request",
    "friend_request",
    "follow_accepted",
    "friend_accepted",
    "follow_ended",
    "friend_ended",
    "follower_removed",
    "new_follower",
  ])("another member's %s entry from before entries kept whom they are about goes by its topic", async (reason) => {
    const [gone, other] = [await seed("l"), await seed("m")];
    await admin(`
      INSERT INTO app.notification (user_id, reason, topic) VALUES
        ('${other.userId}', '${reason}', '${gone.did}'),
        ('${other.userId}', '${reason}', 'l.test'),
        ('${other.userId}', '${reason}', 'm.test')`);
    await eraseRows(backend, gone);
    expect(
      await admin(`SELECT topic FROM app.notification WHERE user_id = '${other.userId}' AND topic IS NOT NULL`),
    ).toBe("m.test");
  });

  test("another member's entry about them goes too when they have changed their handle since", async () => {
    const [gone, other] = [await seed("g"), await seed("h")];
    const inbox = createNotificationStore(backend);
    const about = { about: gone.did, topic: "earlier.test" };
    await inbox.insert(other.userId, { reason: "new_follower", ...about }, new Date());
    await inbox.insertUnder(other.userId, { reason: "friend_request", sourceKey: "request", ...about }, 1, 24);
    await inbox.insert(other.userId, { reason: "new_follower", topic: "g.test", about: other.did }, new Date());
    await eraseRows(backend, gone);
    expect(
      await admin(`SELECT reason || ' ' || about FROM app.notification
        WHERE user_id = '${other.userId}' AND topic IS NOT NULL`),
    ).toBe(`new_follower ${other.did}`);
    // The event it told of names them too.
    expect(await admin(`SELECT count(*) FROM app.notification_event WHERE about = '${gone.did}'`)).toBe("0");
  });

  test("a member with no session left still loses the rest", async () => {
    const member = await seed("c");
    await eraseRows(backend, { ...member, sessionIds: [] });
    expect(await countsOf(member)).toBe("0|0|0|0|2|0|0|0|0|0|0|0|0|0|0|0|0|0|0|0");
  });

  test("every row Better Auth keeps under a user goes with the user, whatever table it is in", async () => {
    // Told by the foreign keys: each table with a user's id has one to them that deletes its rows.
    const kept = await admin(`
      SELECT c.table_name FROM information_schema.columns c
       WHERE c.table_schema = 'auth' AND c.column_name = 'userId' AND NOT EXISTS (
         SELECT 1 FROM pg_constraint k JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey)
          WHERE k.contype = 'f' AND k.confdeltype = 'c' AND a.attname = 'userId'
            AND k.conrelid = format('auth.%I', c.table_name)::regclass AND k.confrelid = 'auth."user"'::regclass)`);
    expect(kept).toBe("");
  });

  test("every column in any schema that names a member is one erasure covers, or a named exception", async () => {
    const found = await admin(`
      SELECT c.table_schema || '.' || c.table_name || '.' || c.column_name
        FROM information_schema.columns c
       WHERE c.table_schema NOT IN ('pg_catalog', 'information_schema')
         AND (c.domain_name = 'did' OR c.column_name IN ('did', 'user_id', 'session_id', 'userId', 'sessionId'))
       ORDER BY 1`);
    const covered = [
      "app.access_ended.actor",
      "app.access_ended.other",
      "app.chat_account.did",
      "app.discoverability.did",
      "app.graph_due.did",
      "app.group_grant.member_did",
      "app.member_trust.did",
      "app.notification.about",
      "app.notification.user_id",
      "app.notification_account_seen.user_id",
      "app.notification_choices.user_id",
      "app.notification_event.about",
      "app.notification_event.user_id",
      "app.notification_session_seen.session_id",
      "app.page_narrowing.did",
      "app.page_unpublished.did",
      "app.plugin_deletion.did",
      "app.plugin_installation.did",
      "app.profile_level.did",
      "appview.account.did",
      "appview.comparison_due.did",
      "appview.deletion.did",
      "appview.page_change.did",
      "appview.record.did",
    ];
    const exceptions: Record<string, string> = {
      "app.account_leaving.did": "a view of the two tables erasure keeps",
      "app.awaiting_agreement.did": "a view of auth.account, whose rows Better Auth deletes with the user",
      "app.oauth_session.did": "the AT Protocol token set, deleted when erasure ends the grant",
      "app.replaced_grant.did": "a token set a newer sign-in replaced, deleted when erasure ends the grant",
      "app.chat_session_end.session_id": "a session that no longer exists, deleted once the door ends it",
      "app.erased_member.did": "what erasure keeps, so people search stops listing the DID",
      "appview.comparison.did": "where the comparison of everyone was cut off, until the next one goes on from there",
      "appview.left_repo.did": "an erased member's DID, until they are back and Tap follows their repo again",
      "app.member.did": "a view of auth.account, whose rows Better Auth deletes with the user",
      "app.erasure_pending.did": "erasure's own record until the retry confirms it finished",
      "app.erasure_pending.user_id": "erasure's own record until the retry confirms it finished",
      "app.group_grant.group_did": "names a community, not a member",
      "auth.account.userId": "Better Auth's, cascaded when the user is deleted",
      "auth.oauthAccessToken.sessionId": "a session's own, in a row that goes with the user",
      "auth.oauthAccessToken.userId": "Better Auth's, cascaded when the user is deleted",
      "auth.oauthClient.userId": "Better Auth's, cascaded when the user is deleted",
      "auth.oauthConsent.userId": "Better Auth's, cascaded when the user is deleted",
      "auth.oauthRefreshToken.sessionId": "a session's own, in a row that goes with the user",
      "auth.oauthRefreshToken.userId": "Better Auth's, cascaded when the user is deleted",
      "auth.passkey.userId": "Better Auth's, cascaded when the user is deleted",
      "auth.session.did": "deleted as the erasure starts (createSessionsEnd)",
      "auth.session.userId": "Better Auth's, cascaded when the user is deleted",
      "auth.twoFactor.userId": "Better Auth's, cascaded when the user is deleted",
      "door.browser.did": "the chat door's, erased by eraseAtDoor",
      "door.browser.session_id": "the chat door's, erased by eraseAtDoor",
    };
    expect(found.split("\n")).toEqual([...covered, ...Object.keys(exceptions)].sort());
  });
});
