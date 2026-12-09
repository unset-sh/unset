// What the app shell offers this caller (#lib/shell/nav.ts), the notification bell and, with chat on, the chat count
// and setup state. `locals.member` is what the gate found. It reads nothing from the address, so SvelteKit runs it
// again only on `app:bell` or `app:chat-count`, never on a plain navigation. An inbox or chat that cannot answer
// leaves its part unavailable and the page drawn.
import { bellOf, BELL_LIMIT, notificationsOf } from "#lib/server/bell.ts";
import { shellFor } from "#lib/shell/nav.ts";
import { services } from "#lib/server/compose.ts";
import { config } from "#lib/server/runtime.ts";
import { cookieValue } from "#lib/server/sign-in/cookies.ts";
import { timed } from "#lib/server/timing.ts";
import type { LayoutServerLoad } from "./$types";

export const load: LayoutServerLoad = async ({ locals, cookies, request, depends }) => {
  depends("app:bell", "app:chat-count");
  const shell = shellFor(locals.member !== undefined, config.CHAT_ORIGIN);
  // Unset's own accounts, for the official badge (#lib/components/profile/official-badge.svelte), with no answer read as none.
  const listingOfficial = timed("official", () => services().accounts.officialAccounts(locals.deadline));
  if (locals.member === undefined)
    return {
      shell,
      officialAccounts: await listingOfficial,
      ownActor: null,
      bell: null,
      chatUnread: null,
      chatSetup: null,
    };
  const member = locals.member;
  // Asked first and awaited last, so they run beside the inbox; chatCount and chatSetup never throw.
  const counting =
    shell.chat === null
      ? Promise.resolve(null)
      : timed("chat-count", () => services().accounts.chatCount(member.token, locals.deadline));
  const settingUp =
    shell.chat === null
      ? Promise.resolve(null)
      : timed("chat-setup", () => services().accounts.chatSetup(member.token, locals.deadline));
  // The avatar this browser just chose, so the top bar shows it before /avatars/<did>'s five-minute cache runs out.
  const chosen = cookieValue(request.headers.get("cookie"), "avatar");
  const list = await timed("bell", () => notificationsOf(member, locals.deadline, cookies, BELL_LIMIT));
  return {
    shell,
    officialAccounts: await listingOfficial,
    // The caller's DID, for links to their own page (`/me/@[actor=actor]`).
    ownActor: member.did,
    ownAvatar: chosen === null ? undefined : chosen === "none" ? null : chosen,
    bell: bellOf(list),
    chatUnread: await counting,
    chatSetup: await settingUp,
  };
};
