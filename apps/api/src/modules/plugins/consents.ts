// What a member agreed to, held to what Core offers now. A permission a plugin stopped asking for leaves the member's
// consent, and a plugin that is no longer approved is marked to be accepted again, so neither works by itself when it
// comes back. The broker already refuses both while they are gone; this is what makes the refusal last.
import type { ApprovedPlugin, Approvals } from "./broker.ts";

type Asked = ApprovedPlugin & { readonly operations: readonly string[] };

/** The part of the installations this changes (libs/postgres/plugin-installations.ts), for every member at once. */
export type ConsentStore = {
  /** Takes every operation but these out of the consents to one author's plugin. Answers how many changed. */
  keepAsked(plugin: Asked, signal?: AbortSignal): Promise<number>;
  /** Marks every installation of a plugin that is not in `approved` to be accepted again. Answers how many changed. */
  askAgainUnless(approved: readonly Pick<ApprovedPlugin, "author" | "name">[], signal?: AbortSignal): Promise<number>;
};

/**
 * Settles every consent with the approved plugins; repeating it changes nothing more. While the list cannot be told in
 * full it settles nothing: a package that cannot be read for a moment looks the same as one taken out.
 */
export function createConsentUpkeep(approvals: Approvals, store: ConsentStore) {
  return async ({ signal }: { readonly signal?: AbortSignal } = {}): Promise<number> => {
    const approved = await approvals();
    if (approved === null) return 0;
    let changed = 0;
    for (const { operations, ...plugin } of approved)
      if (operations !== null) changed += await store.keepAsked({ ...plugin, operations }, signal);
    // A plugin that comes back is accepted again, also by the same author (ADR 0014). To let it run at once, leave
    // this step out.
    return changed + (await store.askAgainUnless(approved, signal));
  };
}
