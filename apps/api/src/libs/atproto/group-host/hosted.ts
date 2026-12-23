// Whether a DID is a group of unset's group host. The host says which groups it holds, but not who anyone is: the DID's
// own document has to name the host as its data server, and its handle and DID each other, as for any account
// (atproto.com/specs/handle, atproto.com/specs/did). The shared resolver answers from its five-minute cache.
import { type Did, identityErrorIn } from "../../../shared/identity/index.ts";
import type { Identity } from "../identity.ts";

/** `handle` is the verified one; `unavailable` when a lookup got no answer, so nothing is known either way. */
export type HostedGroup =
  { readonly ok: true; readonly handle: string } | { readonly ok: false; readonly reason: "not_found" | "unavailable" };

export type HostedGroups = (group: string, signal?: AbortSignal) => Promise<HostedGroup>;

const LOOKUP_MS = 5_000;
/** How many groups of one list are looked up at a time. */
const AT_ONCE = 10;

export type HostedGroupsOptions = {
  /** The host's public URL. */
  readonly url: URL;
  readonly identity: Pick<Identity, "resolve">;
};

export function createHostedGroups({ url, identity }: HostedGroupsOptions): HostedGroups {
  return async (group, given) => {
    const patience = AbortSignal.timeout(LOOKUP_MS);
    const signal = given === undefined ? patience : AbortSignal.any([given, patience]);
    try {
      const { did, pds, handle } = await identity.resolve(group, { signal });
      if (did !== group || pds?.origin !== url.origin || handle.status === "invalid")
        return { ok: false, reason: "not_found" };
      // An outage keeps the name the group was last verified under, for an hour at most (identity.ts).
      return handle.status === "unavailable"
        ? { ok: false, reason: "unavailable" }
        : { ok: true, handle: handle.handle };
    } catch (error) {
      const known = identityErrorIn(error);
      return { ok: false, reason: known === undefined || known.kind === "unavailable" ? "unavailable" : "not_found" };
    }
  };
}

/**
 * The groups of `list` the host holds, in its order, each with its verified handle, and how many got no answer before
 * `signal` ended the wait. Those the host does not hold are left out.
 */
export async function confirmEach<T extends { readonly did: Did }>(
  list: readonly T[],
  hosted: HostedGroups,
  signal: AbortSignal,
): Promise<{
  readonly confirmed: readonly { readonly group: T; readonly handle: string }[];
  readonly unheard: number;
}> {
  const over = new Promise<HostedGroup>((resolve) => {
    const end = () => resolve({ ok: false, reason: "unavailable" });
    if (signal.aborted) end();
    else signal.addEventListener("abort", end, { once: true });
  });
  const answers: { readonly group: T; readonly read: HostedGroup }[] = [];
  const waiting = list.entries();
  const work = async () => {
    for (const [at, group] of waiting) {
      const read: HostedGroup = signal.aborted
        ? { ok: false, reason: "unavailable" }
        : await Promise.race([hosted(group.did, signal), over]);
      answers[at] = { group, read };
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return {
    confirmed: answers.flatMap(({ group, read }) => (read.ok ? [{ group, handle: read.handle }] : [])),
    unheard: answers.filter(({ read }) => !read.ok && read.reason === "unavailable").length,
  };
}
