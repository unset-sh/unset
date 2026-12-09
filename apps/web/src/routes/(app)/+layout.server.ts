// What the app shell offers this caller (#lib/shell/nav.ts), and the notification bell when they are signed in.
// It reads no cookie itself: `locals.member` is what the gate found. Visiting /notifications marks the listed
// entries seen before the bell is drawn, so the count on that page is the count after the visit. An inbox backend
// cannot answer leaves the bell unavailable and the page itself drawn. With chat on, the chat icon's count is read
// beside it, with where messages setup stands (the "!" on Messages); chat being down leaves neither and the page drawn.
import { redirect } from "@sveltejs/kit";
import { AppError, withErrorParam } from "#lib/errors/index.ts";
import { viewOf } from "#lib/notifications/view.ts";
import { shellFor } from "#lib/shell/nav.ts";
import { services } from "#lib/server/compose.ts";
import { config } from "#lib/server/runtime.ts";
import { cookieValue, dropCookie } from "#lib/server/sign-in/cookies.ts";
import type { LayoutServerLoad } from "./$types";

const BELL_LIMIT = 5;
const PAGE_LIMIT = 50;

export const load: LayoutServerLoad = async ({ locals, cookies, url, request, depends }) => {
  // The shell's chat dock reads the count again when a tab whose box is not counting comes back into view.
  depends("app:chat-count");
  const shell = shellFor(locals.member !== undefined, config.CHAT_ORIGIN);
  // Unset's own accounts, for the official badge (#lib/components/profile/official-badge.svelte), with no answer read as none.
  const listingOfficial = services().accounts.officialAccounts(locals.deadline);
  if (locals.member === undefined)
    return {
      shell,
      officialAccounts: await listingOfficial,
      ownActor: null,
      bell: null,
      inbox: null,
      chatUnread: null,
      chatSetup: null,
    };
  // Asked first and awaited last, so they run beside the inbox; chatCount and chatSetup never throw.
  const counting =
    shell.chat === null ? Promise.resolve(null) : services().accounts.chatCount(locals.member.token, locals.deadline);
  const settingUp =
    shell.chat === null ? Promise.resolve(null) : services().accounts.chatSetup(locals.member.token, locals.deadline);
  // The caller's DID, for links to their own page (`/me/@[actor=actor]`).
  const ownActor = locals.member.did;
  // The avatar this browser just chose, so the top bar shows it before /avatars/<did>'s five-minute cache runs out.
  const chosen = cookieValue(request.headers.get("cookie"), "avatar");
  const ownAvatar = chosen === null ? undefined : chosen === "none" ? null : chosen;
  const onInbox = url.pathname === "/notifications";
  const read = await services()
    .accounts.notifications(locals.member.token, locals.deadline, onInbox ? PAGE_LIMIT : BELL_LIMIT)
    .catch((cause: unknown) => {
      if (cause instanceof AppError && cause.code === "service.unavailable") return null;
      throw cause;
    });
  const officialAccounts = await listingOfficial;
  const unavailable = {
    shell,
    officialAccounts,
    ownActor,
    ownAvatar,
    bell: { state: "unavailable" as const },
    inbox: null,
  };
  if (read === null) return { ...unavailable, chatUnread: await counting, chatSetup: await settingUp };
  if (!read.ok) {
    if (read.sessionEnded) {
      dropCookie(cookies, "session");
      redirect(303, withErrorParam("/login", read.code));
    }
    return { ...unavailable, chatUnread: await counting, chatSetup: await settingUp };
  }
  let entries = read.list.entries.flatMap((entry) => {
    const view = viewOf(entry);
    return view === undefined ? [] : [view];
  });
  // The page keeps what was unseen before this visit marked it, for its Unread filter; the bell shows the marks.
  const listed = entries;
  let count = read.list.count;
  if (onInbox && entries[0] !== undefined) {
    const marked = await services().accounts.markNotificationsSeen(locals.member.token, locals.deadline, entries[0].id);
    if (!marked.ok && marked.sessionEnded) {
      dropCookie(cookies, "session");
      redirect(303, withErrorParam("/login", marked.code));
    }
    if (marked.ok) {
      entries = entries.map((entry) => ({ ...entry, seen: true }));
      count = 0;
    }
  }
  const bell = {
    state: "ready" as const,
    entries: entries.slice(0, BELL_LIMIT),
    count,
    more: read.list.more || entries.length > BELL_LIMIT,
  };
  return {
    shell,
    officialAccounts,
    ownActor,
    ownAvatar,
    bell,
    inbox: onInbox ? { entries: listed, more: read.list.more, error: null } : null,
    chatUnread: await counting,
    chatSetup: await settingUp,
  };
};
