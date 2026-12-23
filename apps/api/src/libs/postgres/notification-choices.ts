// Each member's notification choices as last read from their private space, and what they hid since that their record does
// not say yet (app.notification_choices), as `backend`. The inbox (notification-store.ts) lists and counts by this row,
// so a sender hidden here is hidden at once, whatever is on its way. The record stays the truth.
// Raw SQL: every write asks about the account in its own statement.
import { createDb } from "@unset-sh/db";
import { notificationChoices } from "@unset-sh/db/schema";
import { eq, sql, type SQL } from "drizzle-orm";
import type {
  Choice,
  ChoicesStore,
  HeldChoices,
  Settings,
  Source,
} from "../../modules/preferences/notification-settings/contracts.ts";
import { StoreError } from "../../shared/store-error.ts";
import type { Pool } from "./pool.ts";

/** How long a read stands when nothing says that the record changed. */
export const READ_MINUTES = 60;
/** How long a member's server is left alone after a read that failed. */
export const RETRY_SECONDS = 60;

const encode = (settings: Settings): string => JSON.stringify(Object.fromEntries(settings));

const decode = (stored: unknown): Settings => new Map(Object.entries(stored as Record<string, Choice>)) as Settings;

/** What is hidden here: a sender and the request that hid it, in the order they came (`place`). */
const HIDDEN = sql`unnest(held.muted, held.muted_by) WITH ORDINALITY AS each (sender, by, place)`;
/** Leaves of it what `kept` says. */
const leaving = (kept: SQL) => sql`
  (muted, muted_by) = (SELECT coalesce(array_agg(each.sender ORDER BY each.place), '{}'),
                              coalesce(array_agg(each.by ORDER BY each.place), '{}')
                         FROM ${HIDDEN} WHERE ${kept})`;

const NOTHING_HELD: HeldChoices = {
  settings: null,
  muted: [],
  holds: [],
  hides: 0,
  known: false,
  due: true,
  version: 0,
};

export function createNotificationChoices(pool: Pool): ChoicesStore {
  const db = createDb(pool);
  return {
    async of(userId) {
      const [row] = await db
        .select({
          choices: notificationChoices.choices,
          muted: notificationChoices.muted,
          mutedBy: notificationChoices.mutedBy,
          hides: notificationChoices.hides,
          version: notificationChoices.version,
          readAt: notificationChoices.readAt,
          due: sql<boolean>`
            (${notificationChoices.readAt} IS NULL
              OR ${notificationChoices.readAt} <= now() - make_interval(mins => ${READ_MINUTES}::int)
              OR cardinality(${notificationChoices.muted}) > 0)
            AND (${notificationChoices.failedAt} IS NULL
              OR ${notificationChoices.failedAt} <= now() - make_interval(secs => ${RETRY_SECONDS}::int))`,
        })
        .from(notificationChoices)
        .where(eq(notificationChoices.userId, userId));
      if (row === undefined) return NOTHING_HELD;
      return {
        settings: row.choices === null ? null : decode(row.choices),
        muted: [...new Set(row.muted)] as Source[],
        holds: row.muted.map((source, n) => ({ source: source as Source, by: row.mutedBy[n] ?? "" })),
        hides: row.hides,
        known: row.readAt !== null,
        due: row.due,
        version: row.version,
      };
    },

    async mute(userId, sources, by) {
      const rows = await db.execute<{ hides: string }>(sql`
        INSERT INTO app.notification_choices AS held (user_id, muted, muted_by, hides)
        SELECT ${userId}::uuid, ${sql.param(sources)}::text[], array_fill(${by}::uuid, ARRAY[${sources.length}::int]), 1
         WHERE app.hold_user(${userId}::uuid) = 'here'
        ON CONFLICT (user_id) DO UPDATE
          SET muted = held.muted || excluded.muted, muted_by = held.muted_by || excluded.muted_by,
              hides = held.hides + 1
        RETURNING hides`);
      if (rows[0] === undefined) throw new StoreError("store.superseded");
      return Number(rows[0].hides);
    },

    async unmute(userId, by) {
      await db.execute(sql`
        UPDATE app.notification_choices AS held
           SET ${leaving(sql`each.by <> ${by}::uuid`)}
         WHERE user_id = ${userId}::uuid AND app.hold_user(${userId}::uuid) = 'here'`);
    },

    async wait(userId, by) {
      // Only what came before it: a later request may have come after a save that settles this one.
      await db.execute(sql`
        UPDATE app.notification_choices AS held
           SET ${leaving(sql`NOT EXISTS (
                 SELECT 1 FROM unnest(held.muted, held.muted_by) WITH ORDINALITY AS mine (sender, by, place)
                  WHERE mine.by = ${by}::uuid AND mine.sender = each.sender AND mine.place > each.place)`)}
         WHERE user_id = ${userId}::uuid AND app.hold_user(${userId}::uuid) = 'here'`);
    },

    async saved(userId, settings, settled, version) {
      const [senders, requests] = [settled.map(({ source }) => source), settled.map(({ by }) => by)];
      await db.execute(sql`
        INSERT INTO app.notification_choices AS held (user_id, choices, version, read_at)
        SELECT ${userId}::uuid, ${encode(settings)}::text::jsonb, 1, now()
         WHERE app.hold_user(${userId}::uuid) = 'here'
        ON CONFLICT (user_id) DO UPDATE
          SET choices = excluded.choices, version = held.version + 1, failed_at = NULL,
              read_at = CASE WHEN held.version = ${version}::bigint THEN now() END,
              ${leaving(sql`NOT EXISTS (
                SELECT 1 FROM unnest(${sql.param(senders)}::text[], ${sql.param(requests)}::uuid[]) AS ended (sender, by)
                 WHERE ended.sender = each.sender AND ended.by = each.by)`)}`);
    },

    async read(userId, settings, version) {
      await db.execute(sql`
        INSERT INTO app.notification_choices AS held (user_id, choices, read_at)
        SELECT ${userId}::uuid, ${encode(settings)}::text::jsonb, now()
         WHERE app.hold_user(${userId}::uuid) = 'here'
        ON CONFLICT (user_id) DO UPDATE
          SET choices = excluded.choices, read_at = now(), failed_at = NULL
        WHERE held.version = ${version}::bigint`);
    },

    async failed(userId) {
      await db.execute(sql`
        INSERT INTO app.notification_choices (user_id, failed_at)
        SELECT ${userId}::uuid, now()
         WHERE app.hold_user(${userId}::uuid) = 'here'
        ON CONFLICT (user_id) DO UPDATE SET failed_at = now()`);
    },

    async changed(userId) {
      await db.execute(sql`
        INSERT INTO app.notification_choices AS held (user_id, version)
        SELECT ${userId}::uuid, 1
         WHERE app.hold_user(${userId}::uuid) = 'here'
        ON CONFLICT (user_id) DO UPDATE
          SET version = held.version + 1, read_at = NULL, failed_at = NULL`);
    },
  };
}
