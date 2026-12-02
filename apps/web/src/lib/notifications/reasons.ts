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
} as const satisfies Record<string, ReasonScreen>;

export type NotificationReason = keyof typeof REASON_SCREENS;

/** A reason's row, or none for one this build does not know. */
export const reasonScreen = (reason: string): ReasonScreen | undefined =>
  Object.hasOwn(REASON_SCREENS, reason) ? REASON_SCREENS[reason as NotificationReason] : undefined;
