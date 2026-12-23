// What a member is told when a space of theirs was open to others: always in the inbox, among the notices about the
// account's own safety, which no setting hides. libs/atproto/pds/pds-call.ts says when.
import type { PdsCallDeps } from "../libs/atproto/pds/pds-call.ts";
import type { SpaceType } from "../libs/atproto/pds/space-repo.ts";
import type { NotificationStore } from "../modules/notifications/contracts.ts";
import type { Did } from "../shared/identity/index.ts";
import { notify } from "../shared/notifications.ts";

/** What a space holds, in the words of the notice. */
const HOLDS: Readonly<Record<SpaceType, string>> = {
  "sh.unset.space.private": "what you keep to yourself",
  "sh.unset.space.followers": "what you share with followers",
  "sh.unset.space.friends": "what you share with friends",
  "sh.unset.space.chosen": "what you share with people you choose",
  "sh.unset.space.inbox": "the requests people send you",
};

/** At most one a day for each space and state, as each write to a space that stays open finds it again. */
export const spaceNotices =
  (
    userOf: (did: Did) => Promise<string | null>,
    store: Pick<NotificationStore, "insertUnder">,
  ): NonNullable<PdsCallDeps<never>["spaceOpen"]> =>
  async (did, spaceType, state) => {
    const userId = await userOf(did);
    if (userId === null) return;
    const topic = HOLDS[spaceType as SpaceType];
    const told = await notify(
      { insert: async (checked) => void (await store.insertUnder(userId, checked, 1, 24, [did])) },
      { reason: state === "open" ? "space_open" : "space_closed", topic },
    );
    if (!told.ok) throw new Error("notification.space_refused");
  };
