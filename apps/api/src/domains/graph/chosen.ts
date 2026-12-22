// The people a member chooses for their "People I choose" pages.
import type { Did } from "../identity/index.ts";
import type { Context } from "./context.ts";
import { DONE, type Finished } from "./ended.ts";
import { CHOSEN_LIMIT, OK, fail, type Outcome } from "./types.ts";

const CHOSEN = "sh.unset.space.chosen";

export function createChosen({ members, ended, blocked: hasBlocked }: Context) {
  /** The people the member picked for their "People I choose" pages, without those they are taking off. */
  async function chosen(me: Did): Promise<Outcome<readonly Did[]>> {
    const going = new Set(
      (await ended.of(me))
        .filter(({ actor, action }) => actor === me && (action === "remove_chosen" || action === "block"))
        .map(({ other }) => other),
    );
    const listed = await members.list(me, CHOSEN);
    if (!listed.ok) return fail(listed.failure);
    return { ok: true, value: (listed.value as readonly Did[]).filter((did) => !going.has(did)) };
  }

  /**
   * Adds `other` to the people the member picked. Never the member themself, nor someone they blocked, and at most
   * CHOSEN_LIMIT people; adding someone already there changes nothing.
   */
  async function choose(me: Did, other: Did): Promise<Outcome> {
    if (me === other) return fail("self");
    const blocked = await hasBlocked(me, other);
    if (!blocked.ok) return fail(blocked.failure);
    if (blocked.value) return fail("blocked");
    const listed = await members.list(me, CHOSEN);
    if (!listed.ok) return fail(listed.failure);
    if (listed.value.includes(other)) return OK;
    if (listed.value.length >= CHOSEN_LIMIT) return fail("chosen_full");
    const added = await members.add(me, CHOSEN, [other]);
    return added.ok ? OK : fail(added.failure);
  }

  /** Takes `other` off the list, and is done once the member's server lists them no more. */
  async function takeOff(me: Did, other: Did): Promise<Outcome<Finished>> {
    const removed = await members.remove(me, CHOSEN, [other]);
    if (!removed.ok) return fail(removed.failure);
    const listed = await members.list(me, CHOSEN);
    if (!listed.ok) return fail(listed.failure);
    return listed.value.includes(other) ? fail("failed") : DONE;
  }

  return { chosen, choose, takeOff };
}
