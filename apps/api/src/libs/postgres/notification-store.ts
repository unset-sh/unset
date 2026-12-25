// The notification inbox's rows. Every statement names the member's user id, and every read or delete a browser
// makes also names when that browser's session began, so an id a form sends never reaches another member's row and
// an entry marked older-sessions-only stays out of reach of any browser signed in after it was sent.
// This app's sessions live in `auth`, which the backend role cannot read, so the session id
// and its start time arrive as parameters from the auth adapter.
// Raw SQL for the combined statements, the locks and the time windows; the sweep is cancelled when it is late.
import { createHash } from "node:crypto";
import { compile, createDb, type Tx } from "@unset-sh/db";
import { sql, type SQLWrapper } from "drizzle-orm";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import {
  COMMUNITY_REASONS,
  type Entry,
  type Filter,
  isCommunityReason,
  KEEP_DAYS,
  type ListedEntry,
  type ListPosition,
  type Notification,
  type NotificationId,
  REQUESTER_HIDDEN_HOURS,
  type Reason,
  REASONS,
  RETIRED_REASONS,
  SECURITY_REASONS,
} from "../../shared/notifications.ts";
import type { NoticePermission, NotificationStore, NotificationViewer } from "../../modules/notifications/contracts.ts";
import type { Pool } from "./pool.ts";
import { untilAbort } from "./until-abort.ts";

type Row = {
  id: string;
  reason: string;
  topic: string | null;
  about: string | null;
  text: string | null;
  plugin: string | null;
  plugin_place: string | null;
  created_at: Date;
  own: boolean;
  seen: boolean;
};

/** The account an entry is about: a member, or the community whose reason it is (`isCommunityReason`). */
const aboutOf = ({ about, community }: Notification): string | null => about ?? community ?? null;

/** A plugin's notice under a key it sent before takes the earlier one's place, as a new entry. */
const replacesEarlier = ({ plugin, dedupeKey }: Notification): boolean =>
  plugin !== undefined && dedupeKey !== undefined;

const entryOf = (row: Row): Entry | null => {
  if (!(REASONS as readonly string[]).includes(row.reason)) return null;
  const about = row.about === null ? null : parseDid(row.about);
  const isCommunity = isCommunityReason(row.reason);
  return {
    id: row.id as NotificationId,
    reason: row.reason as Reason,
    topic: row.topic,
    about: isCommunity ? null : about,
    ...(isCommunity && about !== null ? { community: about } : {}),
    text: row.text,
    plugin: row.plugin,
    place: row.plugin_place,
    sentAt: row.created_at,
    own: row.own,
    seen: row.seen,
  };
};

/** The rows of a list, each with its `at`. */
const listedOf = (rows: readonly (Row & { at: string })[]): ListedEntry[] =>
  rows.flatMap((row) => {
    const entry = entryOf(row);
    return entry === null ? [] : [{ ...entry, position: { at: row.at, id: entry.id } }];
  });

/**
 * What the member chose for the sender of `n`, an entry or one about to be: `s.name` is the sender's (null for
 * security), `s.own` a community's when it has a choice of its own (modules/preferences/notification-settings/settings.ts
 * `sourceOf`, `choiceFor`). `c` is the member's notification_choices.
 */
const CHOSEN = sql`
  CROSS JOIN LATERAL (
     SELECT k.name, CASE WHEN c.choices ? k.community OR k.community = ANY(c.muted) THEN k.community END AS own
       FROM (SELECT CASE WHEN n.reason = ANY(${sql.param(SECURITY_REASONS)}::text[]) THEN NULL
                         WHEN n.reason = ANY(${sql.param(COMMUNITY_REASONS)}::text[]) THEN 'communities'
                         WHEN n.reason = 'plugin' THEN 'plugin:' || coalesce(n.plugin, '')
                         ELSE 'people' END AS name,
                    CASE WHEN n.reason = ANY(${sql.param(COMMUNITY_REASONS)}::text[]) THEN 'community:' || n.about
                         END AS community) AS k
   ) AS s`;
/**
 * Whether that sender is shown; null while the member's choices are not known: never read, or not since they may have
 * changed. One hidden here is hidden all the same.
 */
const LISTED = sql`
  CASE WHEN s.name IS NULL THEN true
       WHEN coalesce(s.own, s.name) = ANY(c.muted) THEN false
       WHEN c.read_at IS NULL THEN NULL
       ELSE coalesce((c.choices -> coalesce(s.own, s.name) ->> 'show')::boolean, true) END`;

/**
 * Whether the member hides the sender of `notification`, which stays so until the caller's transaction ends: a save of
 * their choices waits for it, and one that came first is what is read here. Asked before anything is written, so a
 * hidden notice neither waits to come back nor takes an earlier one's place. True for a member who is gone or going.
 */
async function isHidden(tx: Tx, userId: string, notification: Notification): Promise<boolean> {
  if (SECURITY_REASONS.includes(notification.reason)) return false;
  // A row to lock, for a member whose choices were never read. Holding the user comes first, as in every other write.
  await tx.execute(sql`
    INSERT INTO app.notification_choices (user_id)
    SELECT ${userId}::uuid WHERE app.hold_user(${userId}::uuid) = 'here'
    ON CONFLICT (user_id) DO NOTHING`);
  const [found] = await tx.execute<{ hidden: boolean }>(sql`
    SELECT ${LISTED} IS FALSE AS hidden
      FROM (SELECT ${notification.reason}::text AS reason, ${aboutOf(notification)}::text AS about,
                   ${notification.plugin ?? null}::text AS plugin) AS n
     CROSS JOIN (SELECT choices, muted, read_at FROM app.notification_choices WHERE user_id = ${userId}::uuid FOR SHARE) AS c
     ${CHOSEN}`);
  return found?.hidden !== false;
}

const eventOf = (reason: Reason, sourceKey: string): string =>
  createHash("sha256").update(`${reason}\n${sourceKey}`).digest("base64url");

/**
 * Records the event `notification` tells of, and answers whether it is new to the member: false once it was handled or
 * taken back, and for a member who is gone. One without a key is always new. The same event on its way in another
 * transaction is waited for.
 */
async function isNew(tx: Tx, userId: string, notification: Notification): Promise<boolean> {
  const { reason, sourceKey } = notification;
  if (sourceKey === undefined) return true;
  const rows = await tx.execute(sql`
    INSERT INTO app.notification_event (user_id, event, reason, about)
    SELECT ${userId}::uuid, ${eventOf(reason, sourceKey)}::text, ${reason}::text, ${aboutOf(notification)}::text
     WHERE app.hold_user(${userId}::uuid) = 'here'
    ON CONFLICT (user_id, event) DO NOTHING
    RETURNING 1`);
  return rows.length > 0;
}

/** Notes that the entry `id` stands for the event `notification` tells of. */
async function standFor(tx: Tx, userId: string, { reason, sourceKey }: Notification, id: string | null) {
  if (sourceKey === undefined || id === null) return;
  await tx.execute(sql`
    UPDATE app.notification_event SET notification_id = ${id}::uuid
     WHERE user_id = ${userId}::uuid AND event = ${eventOf(reason, sourceKey)}`);
}

/** One at a time for a member's notices that are alike, `source` being what makes them so, until the transaction ends. */
const alikeInTurn = (tx: Tx, userId: string, reason: Reason, source: string | null) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${userId}/${reason}/${source ?? ""}`}, 0))`);

/**
 * One at a time for everything stored in a member's inbox, until the transaction ends. So an entry another transaction can
 * see arrived before every entry still on its way, and marking it seen covers none of those.
 */
const arriveInTurn = (tx: Tx, userId: string) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${userId}/arrivals`}, 0))`);

/** NotificationStore.insert, inside the caller's transaction. */
async function insertIn(
  tx: Tx,
  userId: string,
  notification: Notification,
  sentAt?: Date,
): Promise<"inserted" | "hidden" | "handled"> {
  const hidden = await isHidden(tx, userId, notification);
  // A hidden sender's event is recorded too, so it does not come back once they are shown.
  if (!(await isNew(tx, userId, notification))) return "handled";
  if (hidden) return "hidden";
  const at = sentAt?.toISOString() ?? null;
  await arriveInTurn(tx, userId);
  if (replacesEarlier(notification))
    await tx.execute(sql`
            DELETE FROM app.notification
             WHERE user_id = ${userId}::uuid AND dedupe_key = ${notification.dedupeKey ?? null}
               AND plugin = ${notification.plugin ?? null}
          `);
  const [entry] = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.notification
          (user_id, reason, topic, about, text, plugin, plugin_place, dedupe_key, older_sessions_only,
           requester_session_id, created_at)
        SELECT
          ${userId}::uuid,
          ${notification.reason}::text,
          ${notification.topic ?? null}::text,
          ${aboutOf(notification)}::text,
          ${notification.text ?? null}::text,
          ${notification.plugin ?? null}::text,
          ${notification.place ?? null}::text,
          ${notification.dedupeKey ?? null}::text,
          ${notification.olderSessionsOnly ?? false}::boolean,
          ${notification.requesterSessionId ?? null}::uuid,
          COALESCE(${at}::timestamptz, now())
         WHERE app.hold_user(${userId}::uuid) = 'here'
        ON CONFLICT (user_id, dedupe_key) DO NOTHING
        RETURNING id
      `);
  await standFor(tx, userId, notification, entry?.id ?? null);
  return "inserted";
}

/**
 * Whether one of `members` was erased or that has begun. Their locks are held until the caller's transaction ends, so an
 * erasure (member-rows.ts) either finds the entry it writes or is seen here. In one order everywhere, so two notices
 * between the same members never wait for each other.
 */
async function isLeaving(tx: Tx, members: readonly Did[]): Promise<boolean> {
  if (members.length === 0) return false;
  // Asked as the inner query hands them out, which is in order.
  const states = await tx.execute<{ state: string }>(sql`
    SELECT app.hold_account(did) AS state
      FROM (SELECT did FROM unnest(${sql.param(members.toSorted())}::text[]) WITH ORDINALITY AS held (did, place)
             ORDER BY place OFFSET 0) AS held`);
  return states.length !== members.length || states.some(({ state }) => state !== "here");
}

/** NotificationStore.insertUnder, inside the caller's transaction. */
async function insertUnderIn(
  tx: Tx,
  userId: string,
  notification: Notification,
  limit: number,
  hours: number,
  members: readonly Did[] = [],
): Promise<"inserted" | "hidden" | "handled" | "over_limit"> {
  if (await isLeaving(tx, members)) return "hidden";
  const hidden = await isHidden(tx, userId, notification);
  // A plugin's notices are counted by the plugin; one about a member or a community by its reason and them, any
  // other source's by its reason and topic. A transaction-scoped advisory lock on that makes concurrent sends count one after another.
  const source = notification.plugin ?? aboutOf(notification) ?? notification.topic ?? null;
  await alikeInTurn(tx, userId, notification.reason, source);
  if (!(await isNew(tx, userId, notification))) return "handled";
  if (hidden) return "hidden";
  const [counted] = await tx.execute<{ sent: number; newest: string | null }>(sql`
          SELECT count(*)::int AS sent, (array_agg(id ORDER BY created_at DESC))[1] AS newest FROM app.notification
           WHERE user_id = ${userId}::uuid AND reason = ${notification.reason}
             AND coalesce(plugin, about, topic) IS NOT DISTINCT FROM ${source}
             AND created_at > now() - make_interval(hours => ${hours}::int)
        `);
  if ((counted?.sent ?? limit) >= limit) {
    // The newest entry tells of this event too. A plugin's notice says something of its own, so it was not told.
    if (notification.plugin === undefined) await standFor(tx, userId, notification, counted?.newest ?? null);
    else if (notification.sourceKey !== undefined)
      await tx.execute(sql`
        DELETE FROM app.notification_event
         WHERE user_id = ${userId}::uuid AND event = ${eventOf(notification.reason, notification.sourceKey)}`);
    return "over_limit";
  }
  await arriveInTurn(tx, userId);
  if (replacesEarlier(notification))
    await tx.execute(sql`
            DELETE FROM app.notification
             WHERE user_id = ${userId}::uuid AND dedupe_key = ${notification.dedupeKey ?? null}
               AND plugin = ${notification.plugin ?? null}
          `);
  const rows = await tx.execute<{ id: string }>(sql`
          INSERT INTO app.notification (user_id, reason, topic, about, text, plugin, plugin_place, dedupe_key)
          SELECT ${userId}::uuid, ${notification.reason}::text, ${notification.topic ?? null}::text,
                 ${aboutOf(notification)}::text, ${notification.text ?? null}::text, ${notification.plugin ?? null}::text,
                 ${notification.place ?? null}::text, ${notification.dedupeKey ?? null}::text
           WHERE app.hold_user(${userId}::uuid) = 'here'
          ON CONFLICT (user_id, dedupe_key) DO NOTHING
          RETURNING id
        `);
  await standFor(tx, userId, notification, rows[0]?.id ?? null);
  return rows.length > 0 ? "inserted" : "over_limit";
}

/**
 * Whether `permission` holds, and holds until the caller's transaction ends: the row is locked, so a save or removal of
 * the installation waits for it, and one that came first is what is read here.
 */
async function isPermitted(tx: Tx, { did, plugin, operation, version }: NoticePermission): Promise<boolean> {
  const rows = await tx.execute(sql`
    SELECT 1 FROM app.plugin_installation
     WHERE did = ${did} AND plugin = ${plugin} AND enabled
       AND operations @> ${JSON.stringify([operation])}::text::jsonb
       AND extract(epoch FROM updated_at)::text = ${version}
       FOR SHARE`);
  return rows.length > 0;
}

/**
 * When this browser could first see the entry `n`: once it arrived, or a day after the member asked for it here. The
 * order of the list and the seen marks go by this, so marking the inbox seen meanwhile does not cover it.
 */
const shownAt = (viewer: NotificationViewer, n: ReturnType<typeof sql>) => sql`
  CASE WHEN ${n}.requester_session_id = ${viewer.sessionId}::uuid
       THEN greatest(${n}.arrived_at, ${n}.created_at + make_interval(hours => ${REQUESTER_HIDDEN_HOURS}::int))
       ELSE ${n}.arrived_at END`;

/** Whether what came `at` is within its keep window, which holds even while the sweep is paused (wiring/cleanup.ts). */
export const isKept = (at: SQLWrapper) => sql`${at} > now() - make_interval(days => ${KEEP_DAYS}::int)`;

/**
 * Which of the member's entries `n` this browser may be told of: none past the keep window, no sign-in alert from before
 * its own session, and for a day nothing the member asked for here, which is for their other browsers to see.
 */
export const openTo = (viewer: NotificationViewer) => sql`
       n.user_id = ${viewer.userId}::uuid
   AND (NOT n.older_sessions_only OR n.created_at > ${viewer.sessionCreatedAt.toISOString()}::timestamptz)
   AND (n.requester_session_id IS DISTINCT FROM ${viewer.sessionId}::uuid
        OR n.created_at <= now() - make_interval(hours => ${REQUESTER_HIDDEN_HOURS}::int))
   AND ${isKept(sql`n.created_at`)}`;

/**
 * The member's entries that are not for another browser, dismissed in this one or past the keep window, each with what the member chose for its
 * sender, read in the same statement so a sender hidden a moment ago is hidden here. `listed` is null while their
 * choices are not known: the entry waits.
 */
const entriesFor = (viewer: NotificationViewer) => sql`
  SELECT n.*, ${shownAt(viewer, sql`n`)} AS shown_at, ${LISTED} AS listed, n.requester_session_id IS NOT DISTINCT FROM ${viewer.sessionId}::uuid AS own,
         n.counted AND (s.name IS NULL
           OR coalesce((c.choices -> coalesce(s.own, s.name) ->> 'badge')::boolean, true)) AS on_badge
    FROM app.notification n
    LEFT JOIN app.notification_choices c ON c.user_id = n.user_id
   ${CHOSEN}
   WHERE ${openTo(viewer)}
     AND n.reason <> ALL(${sql.param(RETIRED_REASONS)}::text[])
     AND ${viewer.sessionId}::uuid <> ALL(n.dismissed_by)`;

/** Whether `filter` leaves the entry `v` of the list: all without one. */
const leaves = (filter: Filter | undefined) => {
  const [security, communities] = [
    sql`v.reason = ANY(${sql.param(SECURITY_REASONS)}::text[])`,
    sql`v.reason = ANY(${sql.param(COMMUNITY_REASONS)}::text[])`,
  ];
  switch (filter) {
    case undefined:
      return sql`true`;
    case "unread":
      return sql`NOT v.seen`;
    case "security":
      return security;
    case "communities":
      return communities;
    case "plugins":
      return sql`v.reason = 'plugin'`;
    case "people":
      return sql`NOT (${security} OR ${communities} OR v.reason = 'plugin')`;
  }
};

/**
 * Dismisses those of `chosen`, a select of `id`s among `entriesFor(viewer)`, that this browser did not ask for itself: a
 * notice about the account's security for this browser alone, any other for every one. The update runs though nothing reads
 * it: https://www.postgresql.org/docs/18/queries-with.html#QUERIES-WITH-MODIFYING.
 */
const dismissing = (viewer: NotificationViewer, chosen: ReturnType<typeof sql>) => sql`
  WITH chosen AS (${chosen}), kept AS (
    UPDATE app.notification n SET dismissed_by = array_append(n.dismissed_by, ${viewer.sessionId}::uuid)
      FROM chosen c
     WHERE n.id = c.id AND NOT c.own AND n.reason = ANY(${sql.param(SECURITY_REASONS)}::text[])
  )
  DELETE FROM app.notification n
   USING chosen c
   WHERE n.id = c.id AND NOT c.own AND n.reason <> ALL(${sql.param(SECURITY_REASONS)}::text[])`;

/**
 * `at`, a moment by this process's clock (`now`), as Postgres's clock has it: the two may be seconds apart, and entries
 * carry Postgres's. Right to within half the round trip. All of the millisecond `at` names counts as before it.
 */
async function onPostgresClock(tx: Tx, at: string, now: () => number): Promise<string> {
  const sent = now();
  const [row] = await tx.execute<{ ms: number }>(
    sql`SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS ms`,
  );
  if (row === undefined) throw new Error("clock not read");
  const ahead = (sent + now()) / 2 - row.ms;
  return new Date(Math.ceil(Date.parse(at) + 1 - ahead)).toISOString();
}

/** `now`: this process's clock, which `retract` is given its times by. */
export function createNotificationStore(pool: Pool, now: () => number = Date.now) {
  const db = createDb(pool);
  return {
    /** `sentAt` is the session's start for a sign-in alert, so the two times compare as the same instant. */
    async insert(userId, notification, sentAt): Promise<void> {
      await db.transaction(async (tx) => void (await insertIn(tx, userId, notification, sentAt)));
    },

    async insertPermitted(userId, notification, permission, under) {
      return await db.transaction(async (tx) => {
        if (await isLeaving(tx, [permission.did])) return "denied";
        if (!(await isPermitted(tx, permission))) return "denied";
        if (under !== undefined) return await insertUnderIn(tx, userId, notification, under.limit, under.hours);
        return await insertIn(tx, userId, notification);
      });
    },

    async list(viewer: NotificationViewer, limit: number, after?: ListPosition, filter?: Filter) {
      const rows = await db.execute<(Row & { at: string; unseen: number }) | { id: null; unseen: number }>(sql`
        WITH visible AS (
          SELECT n.*, (extract(epoch FROM n.shown_at) * 1000000)::bigint AS at,
                 coalesce(n.shown_at <= ss.seen_at, false)
                   -- A security notice one session saw is still new to the member's others, as with dismissing it.
                   OR (n.reason <> ALL(${sql.param(SECURITY_REASONS)}::text[])
                       AND coalesce(n.shown_at <= ac.seen_at, false)) AS seen
            FROM (${entriesFor(viewer)}) n
            LEFT JOIN app.notification_session_seen ss ON ss.session_id = ${viewer.sessionId}::uuid
            LEFT JOIN app.notification_account_seen ac ON ac.user_id = n.user_id
           WHERE n.listed
        ),
        -- Counted over everything the browser may see, not the page: an entry kept off the badge can be newer, and a page
        -- or a filter that lists none says nothing about the rest.
        tallied AS (SELECT (count(*) FILTER (WHERE NOT v.seen AND v.on_badge))::int AS unseen FROM visible v),
        -- Keyset paging on the sort order below, by the moment this browser could first see an entry. The position holds
        -- that moment itself, as its entry may be gone.
        page AS (
          SELECT v.* FROM visible v
           WHERE ${leaves(filter)}
             AND (${after?.at ?? null}::bigint IS NULL OR v.at < ${after?.at ?? null}::bigint
                  OR (v.at = ${after?.at ?? null}::bigint AND v.id > ${after?.id ?? null}::uuid))
           ORDER BY v.shown_at DESC, v.id
           LIMIT ${limit}::int
        )
        SELECT p.id, p.reason, p.topic, p.about, p.text, p.plugin, p.plugin_place, p.created_at, p.own, p.seen,
               p.at::text AS at, t.unseen
          FROM tallied t LEFT JOIN page p ON true
         ORDER BY p.shown_at DESC, p.id
      `);
      // A page that lists none is one row with the count alone.
      return {
        entries: listedOf(rows.flatMap((row) => (row.id === null ? [] : [row]))),
        unseen: rows[0]?.unseen ?? 0,
      };
    },

    async hasWaiting(viewer) {
      const [row] = await db.execute<{ waiting: boolean }>(
        sql`SELECT EXISTS (SELECT 1 FROM (${entriesFor(viewer)}) n WHERE n.listed IS NULL) AS waiting`,
      );
      return row?.waiting === true;
    },

    async dismiss(viewer, ids): Promise<void> {
      if (ids.length === 0) return;
      const chosen = sql`
        SELECT v.id, v.own FROM (${entriesFor(viewer)}) v WHERE v.listed AND v.id = ANY(${sql.param(ids)}::uuid[])`;
      await db.execute(dismissing(viewer, chosen));
    },

    async dismissUpTo(viewer: NotificationViewer, upTo: NotificationId): Promise<void> {
      const chosen = sql`
        WITH visible AS (SELECT v.id, v.own, v.shown_at FROM (${entriesFor(viewer)}) v WHERE v.listed)
        SELECT v.id, v.own FROM visible v
         WHERE v.shown_at <= (SELECT u.shown_at FROM visible u WHERE u.id = ${upTo}::uuid)`;
      await db.execute(dismissing(viewer, chosen));
    },

    /**
     * Moves the seen marks forward to `upTo`, an entry this browser may see, and never back. An id this browser
     * may not see matches no row, so no mark moves. One statement, so two browsers marking at once take row locks
     * in the statement's order. An entry before it that waits unlisted (`entriesFor`) was not shown, so it holds the
     * marks back. A mark is when `upTo` could first be seen, so an entry that arrives later is new, whatever time it tells of.
     */
    async markSeen(viewer: NotificationViewer, upTo: NotificationId): Promise<void> {
      await db.execute(sql`
        WITH shown AS (
          SELECT n.shown_at FROM (${entriesFor(viewer)}) n
           WHERE n.listed AND n.id = ${upTo}::uuid
             AND app.hold_user(${viewer.userId}::uuid) = 'here'
        ), covered AS (
          SELECT shown.shown_at FROM shown
           WHERE NOT EXISTS (SELECT 1 FROM (${entriesFor(viewer)}) w
                              WHERE w.listed IS NULL AND w.shown_at <= shown.shown_at)
        ), session_mark AS (
          INSERT INTO app.notification_session_seen (session_id, seen_at)
          SELECT ${viewer.sessionId}::uuid, covered.shown_at FROM covered
          ON CONFLICT (session_id) DO UPDATE
            SET seen_at = greatest(app.notification_session_seen.seen_at, excluded.seen_at)
        )
        INSERT INTO app.notification_account_seen (user_id, seen_at)
        SELECT ${viewer.userId}::uuid, covered.shown_at FROM covered
        ON CONFLICT (user_id) DO UPDATE
          SET seen_at = greatest(app.notification_account_seen.seen_at, excluded.seen_at)
      `);
    },

    async insertUnder(userId, notification, limit, hours, members = []): Promise<boolean> {
      return await db.transaction(
        async (tx) => (await insertUnderIn(tx, userId, notification, limit, hours, members)) === "inserted",
      );
    },

    async insertState(userId, notification, ends, hours) {
      const { reason, topic = null } = notification;
      const states = [reason, ...(ends === undefined ? [] : [ends])].toSorted();
      return await db.transaction(async (tx) => {
        // One name for a state and what ends it, so that the two are told in the order they came.
        await alikeInTurn(tx, userId, states[0] as Reason, topic);
        const [newest] = await tx.execute<{ reason: string }>(sql`
          SELECT reason FROM app.notification
           WHERE user_id = ${userId}::uuid AND reason = ANY(${sql.param(states)}::text[])
             AND topic IS NOT DISTINCT FROM ${topic} AND created_at > now() - make_interval(hours => ${hours}::int)
           ORDER BY created_at DESC LIMIT 1`);
        if (newest?.reason === reason) return "there";
        await arriveInTurn(tx, userId);
        // The clock and not the transaction's start: one that waited above would seem older than what it waited for.
        const rows = await tx.execute(sql`
          INSERT INTO app.notification (user_id, reason, topic, created_at)
          SELECT ${userId}::uuid, ${reason}::text, ${topic}::text, clock_timestamp()
           WHERE app.hold_user(${userId}::uuid) = 'here'
          RETURNING id`);
        return rows.length > 0 ? "stored" : "refused";
      });
    },

    async retract(userId, reason, about, topics, what): Promise<void> {
      const event = what === "all" ? undefined : what.event;
      await db.transaction(async (tx) => {
        const until = what === "all" ? "infinity" : await onPostgresClock(tx, what.until, now);
        // An erasure of `about` deletes what is recorded here, so nothing is once it has begun.
        const leaving = await isLeaving(tx, [about]);
        await alikeInTurn(tx, userId, reason, about);
        if (event === undefined)
          await tx.execute(sql`
            UPDATE app.notification_event SET withdrawn = true
             WHERE user_id = ${userId}::uuid AND reason = ${reason} AND about = ${about} AND NOT withdrawn
               AND handled_at <= ${until}::timestamptz`);
        else if (!leaving)
          // Recorded also when it never arrived, so it stays out if it still does.
          await tx.execute(sql`
            INSERT INTO app.notification_event (user_id, event, reason, about, withdrawn)
            SELECT ${userId}::uuid, ${eventOf(reason, event)}::text, ${reason}::text, ${about}::text, true
             WHERE app.hold_user(${userId}::uuid) = 'here'
            ON CONFLICT (user_id, event) DO UPDATE SET withdrawn = true`);
        await tx.execute(sql`
          DELETE FROM app.notification n
           WHERE n.user_id = ${userId}::uuid AND n.reason = ${reason}
             AND (n.about = ${about} OR (n.about IS NULL AND n.topic = ANY(${sql.param(topics)}::text[])))
             AND coalesce((SELECT bool_and(e.withdrawn) FROM app.notification_event e
                            WHERE e.user_id = n.user_id AND e.notification_id = n.id),
                          n.created_at <= ${until}::timestamptz)`);
      });
    },

    /**
     * Deletes every entry sent more than KEEP_DAYS ago, and every browser's seen mark that old: a mark is when
     * an entry arrived, so one past the window covers no entry left. Events handled that long ago go too. One fixed statement, safe to run twice. Counts entries only.
     */
    async sweep(options?: { readonly signal?: AbortSignal; readonly keepDays?: number }): Promise<number> {
      const days = options?.keepDays ?? KEEP_DAYS;
      const query = compile<{ count: number }[]>(
        pool,
        db.execute(sql`
        WITH deleted AS (
          DELETE FROM app.notification
           WHERE created_at <= now() - make_interval(days => ${days}::int)
          RETURNING 1
        ), marks AS (
          DELETE FROM app.notification_session_seen
           WHERE seen_at <= now() - make_interval(days => ${days}::int)
        ), events AS (
          DELETE FROM app.notification_event
           WHERE handled_at <= now() - make_interval(days => ${days}::int)
        )
        SELECT count(*)::int AS count FROM deleted
      `),
      );
      const rows = await untilAbort(query, options?.signal);
      return rows[0]?.count ?? 0;
    },
  } satisfies NotificationStore;
}
