// The notification inbox's rows. Every statement names the member's user id, and every read or delete a browser
// makes also names when that browser's session began, so an id a form sends never reaches another member's row and
// an entry marked older-sessions-only stays out of reach of any browser signed in after it was sent.
// This app's sessions live in `auth`, which the backend role cannot read, so the session id
// and its start time arrive as parameters from the auth adapter.
// Raw SQL for the combined statements, the locks and the time windows; the sweep is cancelled when it is late.
import { compile, createDb, type Tx } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import {
  COMMUNITY_REASONS,
  type Entry,
  isCommunityReason,
  KEEP_DAYS,
  type Notification,
  type NotificationId,
  REQUESTER_HIDDEN_HOURS,
  type Reason,
  REASONS,
  RETIRED_REASONS,
  SECURITY_REASONS,
} from "../../shared/notifications.ts";
import type { NoticePermission, NotificationStore, NotificationViewer } from "../../modules/notifications/store.ts";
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
  seen: boolean;
};

/** The account an entry is about: a member, or the community whose reason it is (`isCommunityReason`). */
const aboutOf = ({ about, community }: Notification): string | null => about ?? community ?? null;

/** A plugin's notice under a key it sent before takes the earlier one's place, as a new entry, unless it is sent once. */
const replacesEarlier = ({ plugin, dedupeKey, once }: Notification): boolean =>
  plugin !== undefined && dedupeKey !== undefined && once !== true;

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
    seen: row.seen,
  };
};

const rowsOf = (rows: readonly Row[]): Entry[] =>
  rows.flatMap((row) => {
    const entry = entryOf(row);
    return entry === null ? [] : [entry];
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

/** NotificationStore.insert, inside the caller's transaction. */
async function insertIn(
  tx: Tx,
  userId: string,
  notification: Notification,
  sentAt?: Date,
): Promise<"inserted" | "hidden"> {
  if (await isHidden(tx, userId, notification)) return "hidden";
  const at = sentAt?.toISOString() ?? null;
  if (replacesEarlier(notification))
    await tx.execute(sql`
            DELETE FROM app.notification
             WHERE user_id = ${userId}::uuid AND dedupe_key = ${notification.dedupeKey ?? null}
               AND plugin = ${notification.plugin ?? null}
          `);
  await tx.execute(sql`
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
      `);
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
): Promise<"inserted" | "hidden" | "over_limit"> {
  if (await isLeaving(tx, members)) return "hidden";
  if (await isHidden(tx, userId, notification)) return "hidden";
  // A plugin's notices are counted by the plugin; one about a member or a community by its reason and them, any
  // other source's by its reason and topic. A transaction-scoped advisory lock on that makes concurrent sends count one after another.
  const source = notification.plugin ?? aboutOf(notification) ?? notification.topic ?? null;
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${userId}/${notification.reason}/${source ?? ""}`}, 0))`,
  );
  const [counted] = await tx.execute<{ sent: number }>(sql`
          SELECT count(*)::int AS sent FROM app.notification
           WHERE user_id = ${userId}::uuid AND reason = ${notification.reason}
             AND coalesce(plugin, about, topic) IS NOT DISTINCT FROM ${source}
             AND created_at > now() - make_interval(hours => ${hours}::int)
        `);
  if ((counted?.sent ?? limit) >= limit) return "over_limit";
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
 * The member's entries that are not for another browser or past the keep window, each with what the member chose for its
 * sender, read in the same statement so a sender hidden a moment ago is hidden here. `listed` is null while their
 * choices are not known: the entry waits.
 */
const entriesFor = (viewer: NotificationViewer) => sql`
  SELECT n.*, ${LISTED} AS listed,
         n.counted AND (s.name IS NULL
           OR coalesce((c.choices -> coalesce(s.own, s.name) ->> 'badge')::boolean, true)) AS on_badge
    FROM app.notification n
    LEFT JOIN app.notification_choices c ON c.user_id = n.user_id
   ${CHOSEN}
   WHERE n.user_id = ${viewer.userId}::uuid
     AND n.reason <> ALL(${sql.param(RETIRED_REASONS)}::text[])
     AND (NOT n.older_sessions_only OR n.created_at > ${viewer.sessionCreatedAt.toISOString()}::timestamptz)
     AND (n.requester_session_id IS DISTINCT FROM ${viewer.sessionId}::uuid
          OR n.created_at <= now() - make_interval(hours => ${REQUESTER_HIDDEN_HOURS}::int))
     -- The keep window holds even while the sweep is paused (wiring/cleanup.ts).
     AND n.created_at > now() - make_interval(days => ${KEEP_DAYS}::int)`;

export function createNotificationStore(pool: Pool) {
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

    async list(viewer: NotificationViewer, limit: number, after?: NotificationId) {
      const rows = await db.execute<Row & { unseen: number }>(sql`
        WITH visible AS (
          SELECT n.*,
                 coalesce(n.created_at <= ss.seen_at, false)
                   OR (NOT n.older_sessions_only AND coalesce(n.created_at <= ac.seen_at, false))
                   OR (n.older_sessions_only AND n.seen_at IS NOT NULL) AS seen
            FROM (${entriesFor(viewer)}) n
            LEFT JOIN app.notification_session_seen ss ON ss.session_id = ${viewer.sessionId}::uuid
            LEFT JOIN app.notification_account_seen ac ON ac.user_id = n.user_id
           WHERE n.listed
        ),
        -- Counted over everything the browser may see, before paging: an entry kept off the badge can be newer.
        tallied AS (
          SELECT v.*, (count(*) FILTER (WHERE NOT v.seen AND v.on_badge) OVER ())::int AS unseen FROM visible v
        )
        SELECT n.id, n.reason, n.topic, n.about, n.text, n.plugin, n.plugin_place, n.created_at, n.seen, n.unseen
          FROM tallied n
         -- Keyset paging on the sort order below; a cursor that names none of this member's entries matches nothing.
         WHERE (${after ?? null}::uuid IS NULL OR EXISTS (
                 SELECT 1 FROM app.notification c
                  WHERE c.id = ${after ?? null}::uuid AND c.user_id = n.user_id
                    AND (n.created_at < c.created_at OR (n.created_at = c.created_at AND n.id > c.id))))
         ORDER BY n.created_at DESC, n.id
         LIMIT ${limit}::int
      `);
      return { entries: rowsOf(rows), unseen: rows[0]?.unseen ?? 0 };
    },

    async hasWaiting(viewer) {
      const [row] = await db.execute<{ waiting: boolean }>(
        sql`SELECT EXISTS (SELECT 1 FROM (${entriesFor(viewer)}) n WHERE n.listed IS NULL) AS waiting`,
      );
      return row?.waiting === true;
    },

    async dismiss(viewer, ids): Promise<Entry[]> {
      if (ids.length === 0) return [];
      const rows = await db.execute<Row>(sql`
        DELETE FROM app.notification n
         USING (${entriesFor(viewer)}) v
         WHERE n.id = v.id AND v.listed AND v.id = ANY(${sql.param(ids)}::uuid[])
        RETURNING n.id, n.reason, n.topic, n.about, n.text, n.plugin, n.plugin_place, n.created_at, false AS seen
      `);
      return rowsOf(rows);
    },

    async dismissUpTo(viewer: NotificationViewer, upTo: NotificationId): Promise<Entry[]> {
      const rows = await db.execute<Row>(sql`
        WITH visible AS (SELECT v.id, v.created_at FROM (${entriesFor(viewer)}) v WHERE v.listed)
        DELETE FROM app.notification n
         USING visible v
         WHERE n.id = v.id AND v.created_at <= (SELECT u.created_at FROM visible u WHERE u.id = ${upTo}::uuid)
        RETURNING n.id, n.reason, n.topic, n.about, n.text, n.plugin, n.plugin_place, n.created_at, false AS seen
      `);
      return rowsOf(rows);
    },

    /**
     * Moves the seen marks forward to `upTo`, an entry this browser may see, and never back. An id this browser
     * may not see matches no row, so no mark moves. One statement, so two browsers marking at once take row locks
     * in the statement's order. An entry before it that waits unlisted (`entriesFor`) was not shown, so it holds the
     * marks back; an alert's own mark still moves.
     */
    async markSeen(viewer: NotificationViewer, upTo: NotificationId): Promise<void> {
      const at = viewer.sessionCreatedAt.toISOString();
      await db.execute(sql`
        WITH shown AS (
          SELECT n.created_at FROM (${entriesFor(viewer)}) n
           WHERE n.listed AND n.id = ${upTo}::uuid
             AND app.hold_user(${viewer.userId}::uuid) = 'here'
        ), covered AS (
          SELECT shown.created_at FROM shown
           WHERE NOT EXISTS (SELECT 1 FROM (${entriesFor(viewer)}) w
                              WHERE w.listed IS NULL AND w.created_at <= shown.created_at)
        ), session_mark AS (
          INSERT INTO app.notification_session_seen (session_id, seen_at)
          SELECT ${viewer.sessionId}::uuid, covered.created_at FROM covered
          ON CONFLICT (session_id) DO UPDATE
            SET seen_at = greatest(app.notification_session_seen.seen_at, excluded.seen_at)
        ), alerts AS (
          UPDATE app.notification n SET seen_at = now()
            FROM shown
           WHERE n.user_id = ${viewer.userId}::uuid AND n.older_sessions_only AND n.seen_at IS NULL
             AND n.created_at <= shown.created_at
             AND n.created_at > ${at}::timestamptz
        )
        INSERT INTO app.notification_account_seen (user_id, seen_at)
        SELECT ${viewer.userId}::uuid, covered.created_at FROM covered
        ON CONFLICT (user_id) DO UPDATE
          SET seen_at = greatest(app.notification_account_seen.seen_at, excluded.seen_at)
      `);
    },

    async insertUnder(userId, notification, limit, hours, members = []): Promise<boolean> {
      return await db.transaction(
        async (tx) => (await insertUnderIn(tx, userId, notification, limit, hours, members)) === "inserted",
      );
    },

    async retract(userId, reason, about, topics): Promise<void> {
      await db.execute(sql`
        DELETE FROM app.notification
         WHERE user_id = ${userId}::uuid AND reason = ${reason}
           AND (about = ${about} OR (about IS NULL AND topic = ANY(${sql.param(topics)}::text[])))
      `);
    },

    /**
     * Deletes every entry sent more than KEEP_DAYS ago, and every browser's seen mark that old: a mark is an entry's
     * time, so one past the window covers no entry left. One fixed statement, safe to run twice. Counts entries only.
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
        )
        SELECT count(*)::int AS count FROM deleted
      `),
      );
      const rows = await untilAbort(query, options?.signal);
      return rows[0]?.count ?? 0;
    },
  } satisfies NotificationStore;
}
