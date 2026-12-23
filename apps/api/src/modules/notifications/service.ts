// What the notification routes call. No Elysia here: the controller turns each outcome into an HTTP answer.
// The viewer is this browser's Better Auth session. The user id and session id stay inside the API.
import { deviceLabel } from "../../utils/device-label.ts";
import type { Did, HandleVerdict } from "../../shared/identity/index.ts";
import {
  type Entry,
  listOf,
  notify,
  parseNotificationId,
  parseNotificationIds,
  readSize,
} from "../../shared/notifications.ts";
import type { NotificationStore, NotificationViewer } from "./store.ts";
import { within } from "../../utils/within.ts";

export type InboxViewer = NotificationViewer & { readonly did: Did };

export type InboxList = {
  /** Entries wait unlisted: the member's notification settings could not be read yet, so what they hide is not known. */
  readonly waiting: boolean;
  readonly entries: readonly Entry[];
  readonly count: number;
  readonly more: boolean;
};

export type NotificationsPort = {
  /** `after` is the previous page's cursor: an entry id, or absent for the newest page. */
  list(
    headers: Headers,
    limit: number,
    after?: string,
  ): Promise<{ ok: true; list: InboxList } | { ok: false; reason: "no_session" }>;
  markSeen(headers: Headers, upTo: string): Promise<{ ok: true } | { ok: false; reason: "no_session" | "invalid" }>;
  dismiss(headers: Headers, ids: readonly string[]): Promise<{ ok: true } | { ok: false; reason: "no_session" }>;
  dismissUpTo(headers: Headers, upTo: string): Promise<{ ok: true } | { ok: false; reason: "no_session" | "invalid" }>;
  /**
   * A completed sign-in, recorded for the member's other browsers and named by the browser it came from, coarsely
   * ("Firefox on macOS"), never its User-Agent or address. Failure is the caller's to log.
   */
  recordSignIn(viewer: InboxViewer, userAgent: string | undefined): Promise<void>;
};

/** How long the inbox waits for a member's name: anyone can put a slow host behind theirs. */
const NAME_PATIENCE_MS = 2_000;
/** How long it waits for their server to say which senders they hide; the read goes on for the next look. */
const CHOICES_PATIENCE_MS = 2_000;

export function createNotifications(
  store: NotificationStore,
  viewerOf: (headers: Headers) => Promise<InboxViewer | null>,
  handleOf: (did: Did) => Promise<HandleVerdict>,
  /** Whether which senders the member hides is known, read now if it is due. */
  choicesKnown: (member: { readonly did: Did; readonly userId: string }) => Promise<boolean>,
): NotificationsPort {
  /**
   * An entry about a member names them as they are called now, or by their DID: the handle they had when it was sent
   * can be someone else's since. It says who did something, so the last known handle does not serve either.
   */
  const named = async (entry: Entry): Promise<Entry> => {
    if (entry.about === null) return entry;
    const verdict = await within(handleOf(entry.about), NAME_PATIENCE_MS, { status: "unavailable" });
    return { ...entry, topic: verdict.status === "verified" ? verdict.handle : entry.about };
  };
  return {
    async list(headers, limit, after) {
      const viewer = await viewerOf(headers);
      if (viewer === null) return { ok: false, reason: "no_session" };
      const known = await within(choicesKnown(viewer), CHOICES_PATIENCE_MS, false);
      const read = await store.list(viewer, readSize(limit), parseNotificationId(after ?? null) ?? undefined);
      const list = listOf(read, limit);
      const [entries, waiting] = await Promise.all([
        Promise.all(list.entries.map(named)),
        known ? false : store.hasWaiting(viewer),
      ]);
      return { ok: true, list: { ...list, entries, waiting } };
    },
    async markSeen(headers, upTo) {
      const viewer = await viewerOf(headers);
      if (viewer === null) return { ok: false, reason: "no_session" };
      const id = parseNotificationId(upTo);
      if (id === null) return { ok: false, reason: "invalid" };
      await store.markSeen(viewer, id);
      return { ok: true };
    },
    async dismiss(headers, raw) {
      const viewer = await viewerOf(headers);
      if (viewer === null) return { ok: false, reason: "no_session" };
      await store.dismiss(viewer, parseNotificationIds(raw));
      return { ok: true };
    },
    async dismissUpTo(headers, upTo) {
      const viewer = await viewerOf(headers);
      if (viewer === null) return { ok: false, reason: "no_session" };
      const id = parseNotificationId(upTo);
      if (id === null) return { ok: false, reason: "invalid" };
      await store.dismissUpTo(viewer, id);
      return { ok: true };
    },
    async recordSignIn(viewer, userAgent) {
      const sentAt = viewer.sessionCreatedAt;
      const result = await notify(
        { insert: (notification) => store.insert(viewer.userId, notification, sentAt) },
        { reason: "sign_in", topic: deviceLabel(userAgent), olderSessionsOnly: true },
      );
      if (!result.ok) throw new Error("notification.sign_in_refused");
    },
  };
}
