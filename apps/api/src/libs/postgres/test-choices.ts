// A member whose notification settings were read and hide nothing, for tests of the inbox over real Postgres: until they
// were read, only security is listed.
import { createNotificationChoices } from "./notification-choices.ts";
import type { Pool } from "./pool.ts";

/** Stands for `NotificationSettings.known`. */
export const nothingHidden =
  (pool: Pool) =>
  async ({ userId }: { readonly userId: string }): Promise<boolean> => {
    await createNotificationChoices(pool).read(userId, new Map(), 0);
    return true;
  };
