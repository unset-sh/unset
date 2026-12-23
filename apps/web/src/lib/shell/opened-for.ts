// Which member a window was opened for. Another tab can sign in as someone else while this one stays open, and the
// browser sends the newer session with this window's forms. So each form that writes for a member names the one its page
// was drawn for, and the request gate refuses it when the session is another's (lib/server/http/policy.ts `openedFor`).
import { page } from "$app/state";

/** What a script's read says its window was opened for: a member's DID, or `VISITOR`. */
export const OPENED_FOR_HEADER = "x-opened-for";
export const VISITOR = "visitor";

/** The member (null for a visitor) this document was opened for; undefined on the server, which draws for many. */
let opened: string | null | undefined;

/**
 * Keeps whose window this is for as long as its document lives. The root layout calls it with the data the page
 * arrived with, and only the first call counts. Signing in or out always loads a new document.
 */
export function openFor(member: string | null): void {
  if (typeof document !== "undefined" && opened === undefined) opened = member;
}

/** Whose window this is, as a script's read says it; undefined until the first page is drawn. */
export const openedForValue = (): string | undefined => (opened === null ? VISITOR : opened);

/** `address`, a form action or an endpoint a script posts to, naming the member this window was opened for. */
export const asOpened = (address: string): string =>
  naming(address, opened === undefined ? page.data?.openedFor : opened);

/** `address` naming `did`: as the value of the action's own key (`?/save=<did>`), which SvelteKit drops from the address the answer lands on, else as `member`. */
export function naming(address: string, did: string | null | undefined): string {
  if (did === undefined || did === null) return address;
  const [target = "", ...fragment] = address.split("#");
  const named = /[?&]\/\w+(?=&|$)/.test(target)
    ? target.replace(/([?&]\/\w+)(?=&|$)/, `$1=${encodeURIComponent(did)}`)
    : `${target}${target.includes("?") ? "&" : "?"}member=${encodeURIComponent(did)}`;
  return [named, ...fragment].join("#");
}
