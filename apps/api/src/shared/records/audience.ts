// The three audiences a member shares with short of everyone, and the kind of space each one's copies are kept in.
import type { Visibility } from "@unset-sh/authz/visibility";

export const AUDIENCE_SPACES = {
  followers: "sh.unset.space.followers",
  friends: "sh.unset.space.friends",
  chosen: "sh.unset.space.chosen",
} as const;
export type Audience = keyof typeof AUDIENCE_SPACES;
export const isAudience = (visibility: Visibility): visibility is Audience => visibility in AUDIENCE_SPACES;
