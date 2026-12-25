// The notification list the bell and the notifications page read: entries as the page shows them, a session that ended
// sends the member to sign in, and an inbox that cannot answer reads as null.
import type { Cookies } from "@sveltejs/kit";
import { AppError } from "#lib/errors/index.ts";
import { type NotificationView, viewOf } from "#lib/notifications/view.ts";
import type { NotificationFilter } from "./backend/notifications.ts";
import { services } from "./compose.ts";
import { refusalCode } from "./route.ts";
import type { Member } from "./sign-in/session.ts";

export const BELL_LIMIT = 5;

export type NotificationList = {
  readonly entries: readonly NotificationView[];
  readonly count: number;
  /** Where the next older page of this list starts; null when there is none. */
  readonly next: string | null;
  /** Some are held back: which senders the member hides could not be read yet. */
  readonly heldBack: boolean;
};

export type Bell =
  | {
      readonly state: "ready";
      readonly entries: readonly NotificationView[];
      readonly count: number;
      readonly more: boolean;
      readonly heldBack: boolean;
    }
  | { readonly state: "unavailable" };

/** The member's newest `limit` notifications, or a page of what `narrowed` names; null when the inbox cannot answer. */
export async function notificationsOf(
  member: Member,
  deadline: AbortSignal,
  cookies: Cookies,
  limit: number,
  narrowed: { readonly filter?: NotificationFilter; readonly after?: string } = {},
): Promise<NotificationList | null> {
  const read = await services()
    .accounts.notifications(member.token, deadline, limit, narrowed)
    .catch((cause: unknown) => {
      if (cause instanceof AppError && cause.code === "service.unavailable") return null;
      throw cause;
    });
  if (read === null) return null;
  if (!read.ok) {
    refusalCode(read, cookies);
    return null;
  }
  return {
    entries: read.list.entries.flatMap((entry) => {
      const view = viewOf(entry);
      return view === undefined ? [] : [view];
    }),
    count: read.list.count,
    next: read.list.next,
    heldBack: read.list.heldBack,
  };
}

export const bellOf = (list: NotificationList | null): Bell =>
  list === null
    ? { state: "unavailable" }
    : {
        state: "ready",
        entries: list.entries.slice(0, BELL_LIMIT),
        count: list.count,
        more: list.next !== null || list.entries.length > BELL_LIMIT,
        heldBack: list.heldBack,
      };
