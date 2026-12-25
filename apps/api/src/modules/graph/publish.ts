// The public copies of a member's follows and friendships, kept in their own repo.
import type { Did } from "../../shared/identity/index.ts";
import { PREFERENCES_COLLECTION, PREFERENCES_KEY, readPreferences } from "../../shared/records/preferences.ts";
import type { Context } from "./context.ts";
import { followEndedBy, friendEndedBy } from "./ended.ts";
import { OK, SIDE, fail, field, stateOf, type Failure, type Outcome } from "./types.ts";

/** Failures that come before anything is written. */
const REFUSED: ReadonlySet<unknown> = new Set<Failure>(["self", "blocked", "requests_closed"]);

export function createPublisher({ ports, own, ended, now }: Context) {
  /**
   * Brings the public copies in the member's repo in line with their private space and their publicFollows and
   * publicFriends preferences: each accepted follow or friendship as the same lexicon's record, keyed by the other
   * account's DID (packages/lexicons/lexicons/sh/unset/graph/follow.json), without one that has ended before its record says so. The private space stays the record; a copy is redone from it.
   * A list turned off is cleared only when `cleared` (its preference just changed, or a reconcile retries a clear that
   * failed), so other steps cost no reads. No copy is added while the member's account is inactive: the visit their return
   * asks for adds it.
   */
  async function publish(me: Did, cleared = false): Promise<Outcome> {
    const repo = ports.published;
    if (repo === undefined) return OK;
    const stored = await own.get(me, PREFERENCES_COLLECTION, PREFERENCES_KEY);
    if (!stored.ok) return fail(stored.failure);
    const preferences = readPreferences(stored.value?.value ?? null);
    const over = preferences.publicFollows || preferences.publicFriends ? await ended.of(me) : [];
    for (const kind of ["follow", "friend"] as const) {
      const collection = SIDE[kind];
      const on = kind === "follow" ? preferences.publicFollows : preferences.publicFriends;
      if (!on && !cleared) continue;
      const held = on ? await own.list(me, collection) : { ok: true as const, value: [] };
      if (!held.ok) return fail(held.failure);
      const wanted = new Map(
        held.value
          .filter((record) =>
            kind === "follow"
              ? stateOf(record.value) === "accepted" &&
                !followEndedBy(over, me, record.rkey, field(record.value, "createdAt"))
              : field(record.value, "state") === "accepted" && !friendEndedBy(over, me, record.rkey, record.value),
          )
          .map((record) => {
            const at = field(record.value, "createdAt");
            const createdAt = typeof at === "string" ? at : now();
            const copy = { $type: collection, subject: record.rkey, createdAt };
            return [record.rkey, kind === "friend" ? { ...copy, state: "accepted" } : copy] as const;
          }),
      );
      const listed = await repo.list(me, collection);
      if (!listed.ok) return fail(listed.failure);
      const present = new Set(listed.value.map((record) => record.rkey));
      for (const rkey of present) {
        if (wanted.has(rkey)) continue;
        const removed = await repo.remove(me, collection, rkey);
        if (!removed.ok) return fail(removed.failure);
      }
      for (const [rkey, record] of wanted) {
        if (present.has(rkey)) continue;
        if (!(await ports.active(me))) break;
        const put = await repo.put(me, collection, rkey, record);
        if (!put.ok) return fail(put.failure);
      }
    }
    return OK;
  }

  /**
   * `operation`, then the member's public copies brought up to date. A visit by the graph job is asked for before it
   * starts and taken back once all of it is done, so what is cut off or fails is finished without the member.
   */
  const publishing =
    <Args extends readonly unknown[], T, F = Failure>(operation: (me: Did, ...args: Args) => Promise<Outcome<T, F>>) =>
    async (me: Did, ...args: Args): Promise<Outcome<T, F>> => {
      // Both ports log their own failure; the records in the member's space remain, for the job's look at everyone.
      // ast-grep-ignore: no-silent-catch
      const finished = await ports.ahead?.(me).catch(() => undefined);
      const result = await operation(me, ...args);
      const settled = result.ok ? (await publish(me)).ok : REFUSED.has(result.failure);
      // ast-grep-ignore: no-silent-catch
      if (settled) await finished?.().catch(() => undefined);
      return result;
    };

  return { publish, publishing };
}
