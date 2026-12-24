// How each notification reason is shown. The list, the detail and the bell read this table and nothing else.
// The domain's REASONS and this table name the same set; reasons.test.ts fails until they agree. The sign-in alert's button opens Security,
// which already lists this member's browsers. This does not add a devices feature.
import type { IconName } from "@unset-sh/ui/components/icon/index.js";
import type { StaticRoute } from "#lib/static-route.ts";

export type ReasonScreen = {
  readonly title: string;
  /** The title when the entry names its topic: `{topic}` stands for it. */
  readonly topicTitle?: string;
  /** Titles by topic, for a reason whose topic is a code of the API's; one not here keeps `title`. */
  readonly titles?: Readonly<Record<string, string>>;
  /** The body when the entry names its topic. */
  readonly topicBody?: string;
  readonly hint: string;
  readonly body: string;
  readonly action: string;
  readonly icon: IconName;
  readonly href: StaticRoute;
};

export const REASON_SCREENS = {
  sign_in: {
    title: "New sign-in to your account",
    topicTitle: "New sign-in from {topic}",
    hint: "Not you? Sign that browser out in Security.",
    body: "Your account was signed in to from another browser. If it was you, there is nothing to do. If not, sign that browser out in Security.",
    action: "Review signed-in browsers",
    icon: "devices",
    href: "/(app)/settings/security",
  },
  // Follows and friendships: a pointer to the request or notice in the member's inbox, which Notifications reads.
  // follow_request and follow_accepted are no longer sent; entries from before follows needed no answer still show.
  follow_request: {
    title: "New follow request",
    topicTitle: "{topic} wanted to follow you",
    hint: "Follows no longer need an answer.",
    body: "Someone asked to follow you. Follows no longer need an answer: anyone may follow you.",
    topicBody: "{topic} asked to follow you. Follows no longer need an answer: anyone may follow you.",
    action: "Open Notifications",
    icon: "tabler:user-plus",
    href: "/(app)/notifications",
  },
  friend_request: {
    title: "New friend request",
    topicTitle: "{topic} wants to be friends",
    hint: "Accept or decline it under Requests.",
    body: "Someone asked to be your friend. Approving lets each of you see what the other shares with friends.",
    topicBody: "{topic} asked to be your friend. Approving lets each of you see what the other shares with friends.",
    action: "Answer requests",
    icon: "tabler:user-plus",
    href: "/(app)/notifications",
  },
  follow_accepted: {
    title: "Your follow request was approved",
    topicTitle: "{topic} approved your follow request",
    hint: "You now see what they share with followers.",
    body: "Your request to follow was approved. Their page now shows you what they share with followers.",
    action: "Open Notifications",
    icon: "tabler:user-check",
    href: "/(app)/notifications",
  },
  friend_accepted: {
    title: "Your friend request was approved",
    topicTitle: "{topic} is now your friend",
    hint: "You each see what the other shares with friends.",
    body: "Your friend request was approved. You each now see what the other shares with friends.",
    action: "Open Notifications",
    icon: "tabler:user-check",
    href: "/(app)/notifications",
  },
  // Chat: the member's chat key, or the old history its resets kept. The topic is when, in UTC.
  chat_key_reset: {
    title: "Your Messages key was reset",
    topicTitle: "Your Messages key was reset on {topic}",
    hint: "Not you? Review Security now.",
    body: "Your messages now use a new recovery key. Your old messages stay locked until you enter your old recovery key. If this wasn't you, review your signed-in browsers and passkeys in Security.",
    action: "Open Security",
    icon: "tabler:key",
    href: "/(app)/settings/security",
  },
  chat_history_deleted: {
    title: "Your old messages were deleted",
    topicTitle: "Your old messages were deleted on {topic}",
    hint: "Old messages from before your key resets can't be read any more.",
    body: "The old messages kept for your old recovery keys and every photo and file you sent were deleted, and no old recovery key can open them any more. Text your current key opens is untouched. If this wasn't you, review Security now.",
    action: "Open Security",
    icon: "tabler:trash",
    href: "/(app)/settings/security",
  },
  new_follower: {
    title: "You have a new follower",
    topicTitle: "{topic} followed you",
    hint: "They now see what you share with followers.",
    body: "Someone followed you. Anyone may follow you; they now see what you share with followers.",
    topicBody: "{topic} followed you. Anyone may follow you; they now see what you share with followers.",
    action: "Open Notifications",
    icon: "tabler:user-plus",
    href: "/(app)/notifications",
  },
  // A plugin's notice: the topic is the plugin's title, and the body its own text (view.ts).
  plugin: {
    title: "A plugin sent you a notice",
    topicTitle: "{topic}",
    hint: "From a plugin you installed.",
    body: "A plugin you installed sent you a notice.",
    action: "Open Plugins",
    icon: "apps",
    href: "/(app)/settings/plugins",
  },
  community_join_request: {
    title: "Someone asked to join your community",
    topicTitle: "Someone asked to join {topic}",
    hint: "Let them in or turn them down on the community's page.",
    body: "Someone asked to join a community you admit people to. Read their answers on the community's page, then let them in or turn them down.",
    topicBody:
      "Someone asked to join {topic}. Read their answers on the community's page, then let them in or turn them down.",
    action: "Open community",
    icon: "tabler:user-plus",
    href: "/(app)/communities",
  },
  community_accepted: {
    title: "You were let into a community",
    topicTitle: "You're now a member of {topic}",
    hint: "You now see what it shares with members.",
    body: "Your request to join a community was approved. You now see its Members tab.",
    topicBody: "Your request to join {topic} was approved. You now see its Members tab.",
    action: "Open community",
    icon: "tabler:user-check",
    href: "/(app)/communities",
  },
  account_deletion_requested: {
    title: "Someone asked to delete your account",
    hint: "Not you? Cancel it in Account settings.",
    body: "A browser signed in to your account asked to delete your unset account without confirming it's you. It can be deleted after 72 hours. If it wasn't you, cancel the request in Account settings, then sign that browser out in Security.",
    action: "Review the request",
    icon: "warning",
    href: "/(app)/settings/account",
  },
  // A space of the member's that another app opened. The topic is what is in it.
  space_open: {
    title: "Others can read something you didn't make public",
    topicTitle: "Others can read {topic}",
    hint: "Another app changed who can read it. Treat it as public.",
    body: "Another app you gave access to your account changed who can read something you keep there. Treat what is in it as public. unset saves nothing new there while others can read it, but you can still delete. Where unset can close it, it does, and you get a second notice. If none comes, only an app allowed to change this can close it, such as the one that opened it, or the service that hosts your account. Once it's closed, take that app's access away there.",
    topicBody:
      "Another app you gave access to your account changed who can read {topic}. Treat what is in it as public. unset saves nothing new there while others can read it, but you can still delete. Where unset can close it, it does, and you get a second notice. If none comes, only an app allowed to change this can close it, such as the one that opened it, or the service that hosts your account. Once it's closed, take that app's access away there.",
    action: "Open Security",
    icon: "warning",
    href: "/(app)/settings/security",
  },
  space_closed: {
    title: "Something others could read is closed again",
    topicTitle: "Closed again: {topic}",
    hint: "Others may have read what was in it before.",
    body: "unset closed something another app had opened to others. Someone may have read or copied what was in it before. If you don't know the app that did it, take its access away where your account is hosted.",
    topicBody:
      "unset closed {topic}, which another app had opened to others. Someone may have read or copied what was in it before. If you don't know the app that did it, take its access away where your account is hosted.",
    action: "Open Security",
    icon: "warning",
    href: "/(app)/settings/security",
  },
  space_limited: {
    title: "Another app limits something you share",
    topicTitle: "Another app limits {topic}",
    hint: "It may not reach the people it's for.",
    body: "Another app you gave access to your account limits who can use something you share. unset left that as it is, so it may not reach the people it's for. To lift the limit, use that app, or ask the service that hosts your account.",
    topicBody:
      "Another app you gave access to your account limits {topic}. unset left that as it is, so it may not reach the people it's for. To lift the limit, use that app, or ask the service that hosts your account.",
    action: "Open Security",
    icon: "warning",
    href: "/(app)/settings/security",
  },
  // The topic is what changed (the API's libs/auth/factor-notices.ts `FactorChange`).
  security_changed: {
    title: "A way to confirm it's you was changed",
    titles: {
      passkey_added: "A passkey was added to your account",
      passkey_removed: "A passkey was removed from your account",
      authenticator_added: "An authenticator app was connected to your account",
      authenticator_removed: "The authenticator app was removed from your account",
      backup_codes_replaced: "Your backup codes were replaced",
      email_added: "An email for codes was added to your account",
      email_changed: "Your email for codes was changed",
      email_removed: "Your email for codes was removed",
    },
    hint: "Not you? Check your ways to confirm in Security.",
    body: "A browser signed in to your account did this. If it was you, there is nothing to do. If not, sign that browser out in Security, then check your ways to confirm there.",
    action: "Review Security",
    icon: "tabler:key",
    href: "/(app)/settings/security",
  },
} as const satisfies Record<string, ReasonScreen>;

export type NotificationReason = keyof typeof REASON_SCREENS;

/** A reason's row, or none for one this build does not know. */
export const reasonScreen = (reason: string): ReasonScreen | undefined =>
  Object.hasOwn(REASON_SCREENS, reason) ? REASON_SCREENS[reason as NotificationReason] : undefined;
