// Which member a window was opened for. Another tab can sign in as someone else while this one stays open, and the
// browser sends the newer session with this window's forms. So each form that writes for a member names the one its page
// was drawn for, and the request gate refuses it when the session is another's (lib/server/http/policy.ts `openedFor`).
import { page } from "$app/state";

/**
 * `address`, a form action or an endpoint a script posts to, naming the member this window was opened for. It reads the
 * root layout's data, which is read again only with the whole page, never alone as the shell's is. A page editor keeps
 * its words through such a read, so it names the member it opened with instead (page-editor/target.ts `member`).
 */
export const asOpened = (address: string): string => naming(address, page.data?.openedFor);

/** `address` naming `did`: as the value of the action's own key (`?/save=<did>`), which SvelteKit drops from the address the answer lands on, else as `member`. */
export function naming(address: string, did: string | null | undefined): string {
  if (did === undefined || did === null) return address;
  const [target = "", ...fragment] = address.split("#");
  const named = /[?&]\/\w+(?=&|$)/.test(target)
    ? target.replace(/([?&]\/\w+)(?=&|$)/, `$1=${encodeURIComponent(did)}`)
    : `${target}${target.includes("?") ? "&" : "?"}member=${encodeURIComponent(did)}`;
  return [named, ...fragment].join("#");
}
