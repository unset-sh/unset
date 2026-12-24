// What a member is told when their chat key is reset or their history deleted: always the inbox, and an email only to
// an address proven a day before, since one a stolen session just added would carry the only warning to the thief.
import type { Did } from "../../shared/identity/index.ts";
import { type Notification, notify } from "../../shared/notifications.ts";

/** What the chat tells a member's notification inbox (domains/notifications REASONS), with the time as its topic. */
export type ChatNotice = "chat_key_reset" | "chat_history_deleted";

const PROVEN_FOR_MS = 86_400_000;

export type ChatNoticePorts = {
  readonly memberUser: (did: Did) => Promise<string | null>;
  readonly insert: (userId: string, notification: Notification) => Promise<void>;
  readonly provenEmail: (userId: string, provenBy: Date) => Promise<string | null>;
  /** Absent when no mail server is set up. */
  readonly email?: (to: string, notice: ChatNotice, topic: string) => Promise<"sent" | "failed" | "unanswered">;
  readonly emailFailed: (notice: ChatNotice) => void;
  readonly now: () => number;
};

/** Tells `did` about `notice`; a notice the inbox refuses throws, a failed email is only reported. */
export function createChatNotice(ports: ChatNoticePorts) {
  return async (did: Did, notice: ChatNotice, topic: string, requesterSessionId?: string): Promise<void> => {
    const userId = await ports.memberUser(did);
    if (userId === null) return;
    const told = await notify(
      { insert: (n) => ports.insert(userId, n) },
      { reason: notice, topic, ...(requesterSessionId === undefined ? {} : { requesterSessionId }) },
    );
    if (!told.ok) throw new Error(`notification.${notice}_refused`);
    if (ports.email === undefined) return;
    const to = await ports.provenEmail(userId, new Date(ports.now() - PROVEN_FOR_MS));
    if (to === null) return;
    if ((await ports.email(to, notice, topic)) !== "sent") ports.emailFailed(notice);
  };
}
