// What the notification routes call. No Elysia here: the controller turns each outcome into an HTTP answer.
// The viewer is this browser's Better Auth session. The user id and session id stay inside the API.
import { deviceLabel } from "../../utils/device-label.ts";
import type { Did, HandleVerdict } from "../../shared/identity/index.ts";
import {
  cursorOf,
  type Entry,
  listOf,
  notify,
  parseCursor,
  parseNotificationId,
  parseNotificationIds,
  readSize,
} from "../../shared/notifications.ts";
import type { InboxViewer, NotificationsPort, NotificationStore } from "./contracts.ts";
import { within } from "../../utils/within.ts";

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
  nameOf: (did: Did) => Promise<string | undefined> = () => Promise.resolve(undefined),
  /** Told once for a page some of whose names could not be read; their handles stand alone. */
  namesUnread: () => void = () => undefined,
): NotificationsPort {
  /**
   * An entry about a member names them as they are called now, or by their DID: the handle they had when it was sent
   * can be someone else's since. It says who did something, so the last known handle does not serve either.
   * Anyone may choose any display name, so it is told only beside a handle that is proven.
   */
  const whoIs = async (did: Did, unread: () => void) => {
    const [verdict, name] = await Promise.all([
      within(handleOf(did), NAME_PATIENCE_MS, { status: "unavailable" }),
      within(nameOf(did), NAME_PATIENCE_MS, undefined).catch(() => unread()),
    ]);
    if (verdict.status !== "verified") return { topic: did };
    return { topic: verdict.handle, ...(typeof name === "string" ? { name } : {}) };
  };
  const allNamed = async (entries: readonly Entry[]): Promise<Entry[]> => {
    const abouts = new Set(entries.flatMap(({ about }) => about ?? []));
    let failed = false;
    const unread = () => void (failed = true);
    const who = new Map(await Promise.all([...abouts].map(async (did) => [did, await whoIs(did, unread)] as const)));
    if (failed) namesUnread();
    return entries.map((entry) => ({ ...entry, ...(entry.about === null ? {} : who.get(entry.about)) }));
  };
  return {
    async list(headers, limit, after, filter) {
      const viewer = await viewerOf(headers);
      if (viewer === null) return { ok: false, reason: "no_session" };
      const known = await within(choicesKnown(viewer), CHOICES_PATIENCE_MS, false);
      const from = after === undefined ? undefined : (parseCursor(after) ?? undefined);
      const list = listOf(await store.list(viewer, readSize(limit), from, filter), limit);
      const last = list.more ? list.entries.at(-1) : undefined;
      const [entries, waiting] = await Promise.all([allNamed(list.entries), known ? false : store.hasWaiting(viewer)]);
      return {
        ok: true,
        list: { entries, count: list.count, next: last === undefined ? null : cursorOf(last.position), waiting },
      };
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
