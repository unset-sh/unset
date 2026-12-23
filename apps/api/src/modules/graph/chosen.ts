// The people a member chooses for their "People I choose" pages.
import type { Did } from "../../shared/identity/index.ts";
import type { Context } from "./context.ts";
import { BLOCK, CHOSEN_LIMIT, OK, fail, type Outcome } from "./types.ts";

export function createChosen({ own, members }: Context) {
  /** The people the member picked for their "People I choose" pages. */
  const chosen = (me: Did) => members.list(me, "sh.unset.space.chosen");

  /**
   * Adds `other` to the people the member picked (`on`), or takes them off. Never the member themself, nor someone
   * they blocked, and at most CHOSEN_LIMIT people; adding someone already there changes nothing.
   */
  async function choose(me: Did, other: Did, on: boolean): Promise<Outcome> {
    if (me === other) return fail("self");
    if (!on) {
      const removed = await members.remove(me, "sh.unset.space.chosen", [other]);
      return removed.ok ? OK : fail(removed.failure);
    }
    const blocked = await own.get(me, BLOCK, other);
    if (!blocked.ok) return fail(blocked.failure);
    if (blocked.value !== null) return fail("blocked");
    const chosen = await members.list(me, "sh.unset.space.chosen");
    if (!chosen.ok) return fail(chosen.failure);
    if (chosen.value.includes(other)) return OK;
    if (chosen.value.length >= CHOSEN_LIMIT) return fail("chosen_full");
    const added = await members.add(me, "sh.unset.space.chosen", [other]);
    return added.ok ? OK : fail(added.failure);
  }

  return { chosen, choose };
}
