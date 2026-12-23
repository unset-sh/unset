// Each member's notification choices as last read from their private space, and what they hid since that their record does
// not say yet (app.notification_choices), as `backend`. The inbox (notification-store.ts) lists and counts by this row,
// so a sender hidden here is hidden at once, whatever is on its way. The record stays the truth.
// Raw SQL: every write asks about the account in its own statement.
import { createDb } from "@unset-sh/db";
import { notificationChoices } from "@unset-sh/db/schema";
import { eq, sql } from "drizzle-orm";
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

const NOTHING_HELD: HeldChoices = { settings: null, muted: [], due: true, version: 0 };

export function createNotificationChoices(pool: Pool): ChoicesStore {
  const db = createDb(pool);
  return {
    async of(userId) {
      const [row] = await db
        .select({
          choices: notificationChoices.choices,
          muted: notificationChoices.muted,
          version: notificationChoices.version,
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
        muted: row.muted as Source[],
        due: row.due,
        version: row.version,
      };
    },

    async mute(userId, sources) {
      const rows = await db.execute(sql`
        INSERT INTO app.notification_choices AS held (user_id, muted)
        SELECT ${userId}::uuid, ${sql.param(sources)}::text[]
         WHERE app.hold_user(${userId}::uuid) = 'here'
        ON CONFLICT (user_id) DO UPDATE
          SET muted = ARRAY(SELECT DISTINCT unnest(held.muted || excluded.muted) ORDER BY 1)
        RETURNING user_id`);
      if (rows.length === 0) throw new StoreError("store.superseded");
    },

    async unmute(userId, sources) {
      await db.execute(sql`
        UPDATE app.notification_choices
           SET muted = ARRAY(SELECT each FROM unnest(muted) AS each WHERE each <> ALL(${sql.param(sources)}::text[]))
         WHERE user_id = ${userId}::uuid AND app.hold_user(${userId}::uuid) = 'here'`);
    },

    async saved(userId, settings, settled) {
      await db.execute(sql`
        INSERT INTO app.notification_choices AS held (user_id, choices, version, read_at)
        SELECT ${userId}::uuid, ${encode(settings)}::text::jsonb, 1, now()
         WHERE app.hold_user(${userId}::uuid) = 'here'
        ON CONFLICT (user_id) DO UPDATE
          SET choices = excluded.choices, version = held.version + 1, read_at = now(), failed_at = NULL,
              muted = ARRAY(SELECT each FROM unnest(held.muted) AS each WHERE each <> ALL(${sql.param(settled)}::text[]))`);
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
