// What the member is told while a change to fewer people is not over (`unfinished: "moving"`): unset holds everyone else
// to it already, but the public copy may still be in their account, where others can read it.
import { levelName } from "./card-actions.ts";

/** "not only friends yet". A card without a narrower level of its own is held to the page's. */
export const notOnlyYet = (level: string | null): string =>
  level === null || level === "public"
    ? "not only your page's audience yet"
    : `not ${level === "only-me" || level === "owner-only" ? "" : "only "}${levelName(level).toLowerCase()} yet`;

export const CARD_MOVING = "unset is still moving it, and others may see it until then.";
const PAGE_MOVING = "unset is still moving your cards, and others may see them until then.";
const MAY_ASK = "If a card needs a choice from you, the editor asks you.";

/** Of `count` cards only the member can settle (`undecided`), whose public copy stays until they do. */
const undecidedText = (count: number): string =>
  count === 1
    ? "One card needs a choice from you, and others may see it and its pictures outside unset until then. The editor asks you."
    : `${count} cards need a choice from you, and others may see them and their pictures outside unset until then. The editor asks you.`;

/** What a page at `level` is said to be while others may still see its cards: empty when they can't. */
export function pageNotYet(level: string | null, moving: boolean, undecided: number): string {
  if (!moving && undecided === 0) return "";
  return [
    ...(level === "public" ? [] : [`Your page: ${notOnlyYet(level)}.`]),
    ...(moving ? [PAGE_MOVING] : []),
    undecided === 0 ? MAY_ASK : undecidedText(undecided),
  ].join(" ");
}
