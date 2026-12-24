// Each member's notification settings as every copy of the API reads them: their section of the member's preferences
// record, and what was last read of it in Postgres.
import { PRIVATE_SPACE } from "../libs/atproto/oauth/scopes.ts";
import type { SpaceReads } from "../libs/atproto/space-reader.ts";
import type { ChoicesStore } from "../modules/preferences/notification-settings/contracts.ts";
import { createNotificationSettings } from "../modules/preferences/notification-settings/settings.ts";
import { type Logger, warnOnFailure } from "../shared/log/index.ts";
import type { PreferencesRecord } from "./preferences-record.ts";

export const memberNotificationSettings = (
  record: PreferencesRecord,
  choices: ChoicesStore,
  log: Logger,
  spaces: Pick<SpaceReads, "watch">,
) =>
  createNotificationSettings({
    ...record,
    choices,
    watch: warnOnFailure(log, "notification.settings_watch_failed", async (did) => {
      await spaces.watch(did, `at:space/${did}/${PRIVATE_SPACE}/self`);
    }),
    now: () => new Date().toISOString(),
  });
