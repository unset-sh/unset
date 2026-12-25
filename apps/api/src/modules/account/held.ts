// Where each section of the data export comes from and how long it is kept: one table, whose unset rows quote the
// privacy notice's "How long we keep it" (apps/web/src/lib/legal/privacy.md; held.test.ts holds them to it). And what
// the file says of what is not in it.
import type { MemberExport } from "./export.ts";

type HeldSource = "unset" | "your PDS" | "chat server";
type HeldLabel = { readonly source: HeldSource; readonly kept: string };

const UNTIL_DELETED = "Until you delete your unset.sh account";

export const HELD = {
  account: { source: "unset", kept: UNTIL_DELETED },
  signIns: { source: "unset", kept: "Until you sign out, or 7 days without use" },
  passkeys: { source: "unset", kept: UNTIL_DELETED },
  agentConsents: { source: "unset", kept: UNTIL_DELETED },
  notifications: { source: "unset", kept: "30 days" },
  notificationEvents: { source: "unset", kept: "30 days" },
  notificationSettings: { source: "unset", kept: UNTIL_DELETED },
  searchAndAi: { source: "unset", kept: "Until you turn them all off or delete your account" },
  newMemberLimits: { source: "unset", kept: UNTIL_DELETED },
  chat: { source: "unset", kept: UNTIL_DELETED },
  chatServer: { source: "chat server", kept: "Devices 24 hours from sign-in; encrypted history until you delete it" },
  communities: { source: "unset", kept: UNTIL_DELETED },
  removals: { source: "unset", kept: "Until your sign-in server has them, or you delete your unset.sh account" },
  plugins: { source: "unset", kept: "Until you remove the plugin or delete your unset.sh account" },
  spaces: { source: "your PDS", kept: "On your sign-in server until you delete them there" },
} as const satisfies Record<Exclude<keyof MemberExport, "sections" | "coverage">, HeldLabel>;

/** What a part that could not be read whole lacks. */
export const MISSING = {
  spaces: "Your account provider did not name all of these spaces, so some may be missing.",
  records: "This space could not be read in full, so some or all of its records are missing.",
  chatServer: "The chat server did not answer, so your devices and rooms there are missing.",
} as const;

/** What is never in the file. */
export const OUTSIDE = [
  "Your public records. Settings › Account has them as a separate file.",
  "Pictures and other files. The records in this file only name them.",
  "Your messages, which are encrypted. You can download them from the chat page.",
  "What you left in other people's spaces, such as follow and friend requests.",
  "Records other apps saved in your account where unset keeps nothing of that kind.",
  "Sign-in tokens, keys, your authenticator secret and backup codes.",
  "Counts we keep for two days at most, such as how much you uploaded today.",
  "Notifications and sign-in addresses more than 30 days old, which we delete.",
  "Security alerts meant for your other browsers.",
  "Reports, and what other people asked us to do about you.",
] as const;
