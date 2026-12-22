# 0024. A fence orders the writes to the private space

Status: proposed. Date: 2026-12-22.

## Context

A public repo refuses a commit built on an old head (`swapCommit`). A space has no such check: `space.applyWrites` takes
whatever arrives, whenever it arrives. The page's lock keeps two processes of ours apart, but a process can lose the
lock with a batch already on its way. That batch can then delete the last copy of a private card, or put older words
or an older layout over newer ones ([0023](0023-a-pending-change-only-removes-access.md) names the first).

A space does refuse a batch as a whole when it deletes a record that is gone or creates one that is there.

## Decision

We will keep bookkeeping records in the member's private space, in their own collection (`sh.unset.fence`), and end one
with every batch that changes the private page, its cards or their pictures.

- **Two records, no content.** One is keyed `first`. The other has a key that is used once. Neither says anything about
  the member or their page.
- **Each batch ends the newest and creates the next.** Of all batches built on the same read, one lands. The host
  refuses the others whole, with `RecordNotFound`.
- **The first batch creates `first` too, and nothing deletes it.** Two first batches at once: one wins. Without that
  record, a first batch that arrives after later ones would find nothing in its way.
- **The fence is read before anything a batch is judged by,** as the head is for the repo.
- **A refused fence is a conflict.** The caller reads again and decides again. Nothing sends the same batch twice.
- **A lost answer is settled by reading the fence.** The batch's own key is there: it landed. Otherwise the caller is
  told it is unconfirmed.
- **The copy that stays is written first.** Before a move takes a card's other copy away, it writes the page of the copy
  that stays, also when nothing changes there. That ends the fence every older batch was built on.

The space's revision is still compared just before each write, because an image or an app that ends no fence moves only
that. Erasure deletes the fence before anything else, so a batch on its way is refused and brings nothing back. An
export lists the two records with the others.

## Exceptions

- **A sign-in from before the fence.** Its permission names the space's collections one by one, so it may not write this
  one. The host refuses the batch and writes nothing, and the same writes go again without the fence. The member keeps
  their page with the protection they had before, until they sign in again.
- **The audiences' spaces** have no fence. They hold copies, which are written again from the private page.

## Consequences

**Protection is complete only when every running API and worker image has this change,** and the member has signed in
since. An older image ends no fence, so a late batch of its own lands as before. Both kinds can work on the same space,
before and after a rollback: the older one never reads these records, and the page and the cards keep their keys.

Each read before a private write asks the PDS for one more list. Each batch carries two more writes, three the first
time, out of the 200 a batch may have. A close that finds the private copy already in place makes one private commit
more.

Another app that writes the private page without ending the fence is seen only by the comparison of revisions. It can
delete the records too: the next batch then creates them again.

## Alternatives considered

- **A new key for the card with every move.** The late delete then names a card that is gone. A retry after a lost
  answer makes a second copy, two processes at once do too, and a late page still goes over a newer one. Rejected.
- **A new key for the page with every write.** It orders the writes without a new kind of record. An older image reads
  the page under its fixed key, so after a rollback a member's private cards would seem gone, and that image would start
  a second page. Rejected.
- **One record, counted up from 0.** Once record 0 is deleted, a late first batch can create it again and is accepted.
  Rejected.

No published lexicon fits: `com.atproto.*` has no conditional space write, and none of `community.lexicon.*` or
`site.standard.*` is about ordering writes.

## Revisit when

`com.atproto.space.applyWrites` takes a swap. The fence can then go.

## Sources

- `@atproto/pds` 0.6.0, `api/com/atproto/space/applyWrites.js` and `actor-store/space/transactor.js`: one transaction for
  each batch, no head, and every write's permission is checked before the first is made.
- [`space-fence.check.ts`](../../apps/api/src/libs/atproto/space-fence.check.ts): the cases above on a real PDS.
- [Lexicon Community](https://lexicon.community) and [Standard.site](https://standard.site), read 2026-12-22.
