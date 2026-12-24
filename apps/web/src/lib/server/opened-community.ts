// Which community a page was opened for, which each of its forms names in its address (`community`): a handle can move to
// another community while the page is open, and what was meant for one is never written to the other.
import { services } from "#lib/server/compose.ts";

type Opened = { readonly params: { readonly actor: string }; readonly locals: App.Locals; readonly url: URL };

/** The community the form's page was opened for, while its handle still leads there. */
export async function openedCommunity({ params, locals, url }: Opened) {
  const now = await services().accounts.community(params.actor, locals.deadline);
  if (!now.ok) return now;
  const { did } = now.community;
  return did === url.searchParams.get("community")
    ? ({ ok: true, did } as const)
    : ({ ok: false, code: "community.moved" } as const);
}

/** Whether `url` is where a form of another community's page was sent, so nothing of `did` belongs in the answer. */
export function openedElsewhere(url: URL, did: string): boolean {
  const opened = url.searchParams.get("community");
  return opened !== null && opened !== did;
}
