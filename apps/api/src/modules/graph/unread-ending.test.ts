// Someone missing from a friends list is put back only once it is known that neither ended the friendship. An ending that
// is there and cannot be read is not known to be none.
import { expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { A, B, inboxOf, world } from "./test-world.ts";
import { FRIEND, NOTICE } from "./types.ts";

type World = ReturnType<typeof world>;
const FRIENDS = "sh.unset.space.friends";
const EITHER: readonly (readonly [string, Did, Did])[] = [
  ["who asked", A, B],
  ["who said yes", B, A],
];
const isListed = async (w: World, me: Did, other: Did) => {
  for (const did of [me, me]) await w.graph.reconcile(did);
  return w.list(me, FRIENDS).has(other);
};
/** Friends, of whom `me` lost `other` from the list. */
const missing = async (me: Did, other: Did) => {
  const w = world();
  await w.graph.ask(A, B, "friend");
  await w.graph.answer(B, A, true);
  for (const did of [A, B]) expect(await isListed(w, did, did === A ? B : A)).toBe(true);
  w.list(me, FRIENDS).delete(other);
  return w;
};

test.each(EITHER)(
  "a notice to the one %s that may be an ending keeps the other off the list",
  async (_who, me, other) => {
    const w = await missing(me, other);
    const at = `${inboxOf(me)} ${other} ${NOTICE} 3lzy2ji4naa2k`;
    w.spaces.set(at, { $type: NOTICE, subject: me, kind: "friend-ended", createdAt: "yesterday" });
    expect(await isListed(w, me, other)).toBe(false);
    w.spaces.delete(at);
    expect(await isListed(w, me, other)).toBe(true);
  },
);

test.each(EITHER)("so does the other person's own record that may be one, for the one %s", async (_who, me, other) => {
  const w = await missing(me, other);
  const place = `${other} ${FRIEND} ${me}`;
  const theirs = w.own.get(place) as Record<string, unknown>;
  const { requestId: _id, peerRequestId: _peer, ...bare } = theirs;
  for (const odd of [{ ...theirs, state: "over" }, { ...theirs, state: 1 }, { ...bare, state: "ended" }, {}]) {
    w.own.set(place, odd);
    expect(await isListed(w, me, other)).toBe(false);
  }
  w.own.set(place, theirs);
  expect(await isListed(w, me, other)).toBe(true);
});
