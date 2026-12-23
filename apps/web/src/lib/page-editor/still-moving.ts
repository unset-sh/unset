// What the member is told while a change to fewer people is not over (`unfinished: "moving"`): unset holds everyone else
// to it already, but the public copy may still be in their account, where others can read it.
import { levelName } from "./card-actions.ts";

/** "not only friends yet". A card without a narrower level of its own is held to the page's. */
export const notOnlyYet = (level: string | null): string =>
  level === null || level === "public"
    ? "not only your page's audience yet"
    : `not ${level === "only-me" || level === "owner-only" ? "" : "only "}${levelName(level).toLowerCase()} yet`;

export const CARD_MOVING = "unset is still moving it, and others may see it until then.";
export const PAGE_MOVING =
  "unset is still moving your cards, and others may see them until then. If a card needs a choice from you, the editor asks you.";
