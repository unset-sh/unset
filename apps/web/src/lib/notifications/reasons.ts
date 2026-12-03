// How each notification reason is shown. The list, the detail and the bell read this table and nothing else.
// The domain's REASONS and this table name the same set; reasons.test.ts fails until they agree. The sign-in alert's button opens Security,
// which already lists this member's browsers. This does not add a devices feature.
import type { IconName } from "@unset-sh/ui/components/icon/index.js";
import type { StaticRoute } from "#lib/static-route.ts";

export type ReasonScreen = {
  readonly title: string;
  /** The title when the entry names its topic: `{topic}` stands for it. */
  readonly topicTitle?: string;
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
  follow_request: {
    title: "New follow request",
    topicTitle: "{topic} wants to follow you",
    hint: "Approve or deny it at the top of Notifications.",
    body: "Someone asked to follow you. Approve to let them see what you share with your followers, or deny.",
    action: "Answer requests",
    icon: "tabler:user-plus",
    href: "/(app)/notifications",
  },
  friend_request: {
    title: "New friend request",
    topicTitle: "{topic} wants to be friends",
    hint: "Approve or deny it at the top of Notifications.",
    body: "Someone asked to be your friend. Approving lets each of you see what the other shares with friends.",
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
  follow_ended: {
    title: "Someone unfollowed you",
    topicTitle: "{topic} unfollowed you",
    hint: "They no longer see what you share with followers.",
    body: "Someone stopped following you. They no longer see what you share with followers.",
    action: "Open Notifications",
    icon: "tabler:user-minus",
    href: "/(app)/notifications",
  },
  friend_ended: {
    title: "A friendship ended",
    topicTitle: "{topic} ended your friendship",
    hint: "You no longer see each other's friends-only cards.",
    body: "A friendship ended. Neither of you sees what the other shares with friends any more.",
    action: "Open Notifications",
    icon: "tabler:user-minus",
    href: "/(app)/notifications",
  },
  follower_removed: {
    title: "You were removed as a follower",
    topicTitle: "{topic} removed you as a follower",
    hint: "You no longer see what they share with followers.",
    body: "You no longer follow this member, and you no longer see what they share with followers.",
    action: "Open Notifications",
    icon: "tabler:user-minus",
    href: "/(app)/notifications",
  },
  // Chat: the member's chat key, or the old history its resets kept. The topic is when, "2026-12-03 03:15 UTC".
  chat_key_reset: {
    title: "Your chat key was reset",
    topicTitle: "Your chat key was reset on {topic}",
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
    action: "Open Notifications",
    icon: "tabler:user-plus",
    href: "/(app)/notifications",
  },
} as const satisfies Record<string, ReasonScreen>;

export type NotificationReason = keyof typeof REASON_SCREENS;

/** A reason's row, or none for one this build does not know. */
export const reasonScreen = (reason: string): ReasonScreen | undefined =>
  Object.hasOwn(REASON_SCREENS, reason) ? REASON_SCREENS[reason as NotificationReason] : undefined;
