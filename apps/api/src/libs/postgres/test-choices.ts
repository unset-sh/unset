// A member whose notification settings were read and hide nothing, for tests of the inbox over real Postgres: until they
// were read, only security is listed.
import { createNotificationChoices } from "./notification-choices.ts";
import type { Settings } from "../../modules/preferences/notification-settings/contracts.ts";
import type { Pool } from "./pool.ts";

/** Stands for `NotificationSettings.known`. */
export const nothingHidden =
  (pool: Pool) =>
  async ({ userId }: { readonly userId: string }): Promise<boolean> => {
    await createNotificationChoices(pool).read(userId, new Map(), 0);
    return true;
  };

/** Holds `settings` as what a save by the member wrote, which nothing else changed meanwhile. */
export async function chose(pool: Pool, userId: string, settings: Settings): Promise<void> {
  const choices = createNotificationChoices(pool);
  await choices.saved(userId, settings, [], (await choices.of(userId)).version);
}
