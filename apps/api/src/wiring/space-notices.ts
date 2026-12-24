// What a member is told when a space of theirs was open to others: always in the inbox, among the notices about the
// account's own safety, which no setting hides. libs/atproto/pds/pds-call.ts says when.
import type { ListedSpaceType } from "../libs/atproto/pds/space-repo.ts";
import type { NotificationStore } from "../modules/notifications/contracts.ts";
import type { Did } from "../shared/identity/index.ts";
import { type Notification, notify } from "../shared/notifications.ts";

/** What a space holds, in the words of the notice. */
const HOLDS: Readonly<Record<ListedSpaceType, string>> = {
  "sh.unset.space.private": "what you keep to yourself",
  "sh.unset.space.followers": "what you share with followers",
  "sh.unset.space.friends": "what you share with friends",
  "sh.unset.space.chosen": "what you share with people you choose",
  "sh.unset.space.inbox": "the requests people send you",
  "sh.unset.space.plugin": "what plugins keep for you",
};

const REASON_OF = { open: "space_open", closed: "space_closed", limited: "space_limited" } as const;
/** An opening and a closing each end what the other said. */
const ENDS = { space_open: "space_closed", space_closed: "space_open", space_limited: undefined } as const;

/**
 * Tells the member, unless the last they were told of this space in 24 hours says the same: each write to a space that
 * stays open finds it again. Throws when no such notice is there and none could be stored, so that nothing is changed.
 */
export const spaceNotices =
  (userOf: (did: Did) => Promise<string | null>, store: Pick<NotificationStore, "insertState">) =>
  async (did: Did, spaceType: string, state: keyof typeof REASON_OF): Promise<void> => {
    const userId = await userOf(did);
    const reason = REASON_OF[state];
    let kept: Awaited<ReturnType<NotificationStore["insertState"]>> = "refused";
    const insert = async (checked: Notification) => {
      if (userId !== null) kept = await store.insertState(userId, checked, ENDS[reason], 24);
    };
    const told = await notify({ insert }, { reason, topic: HOLDS[spaceType as ListedSpaceType] });
    if (!told.ok || kept === "refused") throw new Error("notification.space_refused");
  };
