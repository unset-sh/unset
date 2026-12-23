// What a deletion under way was asked with, carried through Better Auth's `deleteUser`, which hands its `beforeDelete`
// only the user: the start of the erasure uses the member's request up in its own transaction (erased-members.ts).
import { AsyncLocalStorage } from "node:async_hooks";

/** `request`: the stored deletion request it is made with; undefined when the member confirmed it just now. */
type Claim = { readonly request: string | undefined };

const current = new AsyncLocalStorage<Claim>();

export const deletingWith = <T>(claim: Claim, work: () => Promise<T>): Promise<T> => current.run(claim, work);

/** Throws when nobody said: a deletion that lost track of its request must not begin without it. */
export function claimOfDeletion(): Claim {
  const claim = current.getStore();
  if (claim === undefined) throw new Error("erase: not known what the deletion was asked with");
  return claim;
}
