// What the app shell offers this caller (#lib/shell/nav.ts), the notification bell and, with chat on, the chat count
// and setup state, and a pending deletion request. `locals.member` is what the gate found. It reads nothing from the address, so SvelteKit runs it
// again only on `app:bell` or `app:chat-count`, never on a plain navigation. An inbox or chat that cannot answer
// leaves its part unavailable and the page drawn.
import { bellOf, BELL_LIMIT, notificationsOf } from "#lib/server/bell.ts";
import { shellFor } from "#lib/shell/nav.ts";
import { only } from "#lib/server/only.ts";
import { services } from "#lib/server/compose.ts";
import { deletionStateOf } from "#lib/server/deletion.ts";
import { extrasDeadline } from "#lib/server/extras.ts";
import { chatSetupOf } from "#lib/server/setup.ts";
import { config } from "#lib/server/runtime.ts";
import { cookieValue } from "#lib/server/sign-in/cookies.ts";
import type { LayoutServerLoad } from "./$types";

export const load: LayoutServerLoad = async ({ locals, cookies, request, depends }) => {
  depends("app:bell", "app:chat-count");
  const shell = shellFor(locals.member !== undefined, config.CHAT_ORIGIN);
  // unset's own accounts, for the official badge (#lib/profile/official-badge.svelte), with no answer read as none.
  const listingOfficial = services().accounts.officialAccounts(locals.deadline);
  if (locals.member === undefined)
    return {
      shell,
      officialAccounts: await listingOfficial,
      ownActor: null,
      bell: null,
      chatUnread: null,
      chatSetup: null,
      deletion: null,
    };
  const member = locals.member;
  // Asked first and awaited last, so they run beside the inbox; chatCount and chatSetup never throw.
  const counting =
    shell.chat === null ? Promise.resolve(null) : services().accounts.chatCount(member.token, locals.deadline);
  const settingUp = shell.chat === null ? Promise.resolve(null) : chatSetupOf(locals, member);
  // The avatar this browser just chose, so the top bar shows it before /avatars/<did>'s five-minute cache runs out.
  // A pending deletion request, or a deletion that has begun, for the banner nothing can dismiss; a read that fails says so rather than showing none.
  const deletion = deletionStateOf(locals, member)
    .then((read) => (read.ok ? only(read.state, "request", "begun") : ("unavailable" as const)))
    .catch(() => "unavailable" as const);
  const chosen = cookieValue(request.headers.get("cookie"), "avatar");
  const list = await notificationsOf(member, extrasDeadline(locals.deadline), cookies, BELL_LIMIT);
  return {
    shell,
    officialAccounts: await listingOfficial,
    // The caller's DID, for links to their own page (`/me/@[actor=actor]`).
    ownActor: member.did,
    ownAvatar: chosen === null ? undefined : chosen === "none" ? null : chosen,
    bell: bellOf(list),
    chatUnread: await counting,
    chatSetup: await settingUp,
    deletion: await deletion,
  };
};
