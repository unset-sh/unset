// What a member agreed to, held to what Core offers now. A permission a plugin stopped asking for leaves the member's
// consent, and a plugin that is no longer approved is marked to be accepted again, so neither works by itself when it
// comes back. The broker already refuses both while they are gone; this is what makes the refusal last.
import type { Did } from "../../shared/identity/index.ts";
import type { ApprovedPlugin, Approvals, PluginId } from "./broker.ts";

type Asked = ApprovedPlugin & { readonly operations: readonly string[] };

/** An installation that may no longer store, whose member's data server is still to be told; `version` as it was read. */
export type EndingWrites = PluginId & { readonly did: Did; readonly version: string };

/**
 * The part of the installations this changes (libs/postgres/plugin-installations.ts), for every member at once. A change
 * that takes storing away puts the installation in `writesToEnd`, in the same statement.
 */
export type ConsentStore = {
  /** Takes every operation but these out of the consents to one author's plugin. Answers how many changed. */
  keepAsked(plugin: Asked, signal?: AbortSignal): Promise<number>;
  /** Marks every installation of a plugin that is not in `approved` to be accepted again. Answers how many changed. */
  askAgainUnless(approved: readonly Pick<ApprovedPlugin, "author" | "name">[], signal?: AbortSignal): Promise<number>;
  /** Those to be told, but none changed over a day ago: a write sent before that has ended by itself. */
  writesToEnd(signal?: AbortSignal): Promise<readonly EndingWrites[]>;
  /** The server of this one was told; does nothing when the installation changed since. */
  writesEnded(ending: EndingWrites): Promise<void>;
};

/** Members' data servers asked at the same time. */
const AT_ONCE = 10;

/**
 * Settles every consent with the approved plugins, then has `endWrites` refuse what a plugin that may no longer store
 * was still writing (space-values.ts); repeating it changes nothing more. While the list cannot be told in full it
 * settles nothing: a package that cannot be read for a moment looks the same as one taken out. A data server that could
 * not be told is asked again at the next pass; this one throws after all others were told.
 */
export function createConsentUpkeep(
  approvals: Approvals,
  store: ConsentStore,
  endWrites: (member: Did, plugin: PluginId) => Promise<void>,
) {
  const tell = async (signal: AbortSignal | undefined): Promise<void> => {
    const ending = await store.writesToEnd(signal);
    const failures: unknown[] = [];
    for (let from = 0; from < ending.length; from += AT_ONCE) {
      signal?.throwIfAborted();
      const told = await Promise.allSettled(
        ending.slice(from, from + AT_ONCE).map(async (each) => {
          await endWrites(each.did, { author: each.author, name: each.name });
          await store.writesEnded(each);
        }),
      );
      failures.push(...told.flatMap((one) => (one.status === "rejected" ? [one.reason as unknown] : [])));
    }
    if (failures.length > 0) throw new AggregateError(failures, `${failures.length} plugins' writes not ended`);
  };
  return async ({ signal }: { readonly signal?: AbortSignal } = {}): Promise<number> => {
    const approved = await approvals();
    if (approved === null) return 0;
    let changed = 0;
    for (const { operations, ...plugin } of approved)
      if (operations !== null) changed += await store.keepAsked({ ...plugin, operations }, signal);
    // A plugin that comes back is accepted again, also by the same author (ADR 0014). To let it run at once, leave
    // this step out.
    changed += await store.askAgainUnless(approved, signal);
    await tell(signal);
    return changed;
  };
}
