# 0024. A fence orders the writes to a member's spaces

Status: proposed. Date: 2026-12-22.

## Context

A public repo refuses a commit built on an old head (`swapCommit`). A space has no such check: `space.applyWrites` takes
whatever arrives, whenever it arrives. The page's lock keeps two processes of ours apart, but a process can lose the
lock with a batch already on its way. That batch can then delete the last copy of a private card, or put older words
or an older layout over newer ones ([0023](0023-a-pending-change-only-removes-access.md) names the first). In the space
of an audience (followers, friends, chosen people) it can bring back a copy the member has just taken away from them.

A space does refuse a batch as a whole when it deletes a record that is gone or creates one that is there.

## Decision

We will keep bookkeeping records in the member's private space and in each audience's, in their own collection
(`sh.unset.fence`), and end one with every batch that changes the page there, its cards or their pictures. All four
spaces use the same functions.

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

- **Relationship records and bookmarks use it too.** A block, follow, friendship and the rest of what `modules/graph` keeps
  in the private space, and each bookmark, go in such a batch each. Ending something ends the fence before it reads, so an older write cannot arrive later and
  bring back what was not there to end. A refused one is built again, up to five times, while its lock is held.
- **Copies are made only from a private page that no earlier batch can still change.** The turn that makes them first ends
  the fence there, unless its own save has just done that. Otherwise a save that outlived its turn could change the
  private page after it was read, and the audience would keep words the member has replaced.
- **An audience's space gets an empty page before its first copies,** in a batch of its own. Taking copies away writes
  nothing in a space that holds none, so without that page a first publish on its way would meet no change. Now it
  brings an empty page, which shows nobody anything, or it is refused.
- **Taking copies away asks the space which cards it holds,** not the page there. A copy another app deleted, or one the
  page does not name, then stops neither a close nor the next publish.

The space's revision is still compared just before each write, because an image or an app that ends no fence moves only
that. Erasure deletes the fence before anything else, so a batch on its way is refused and brings nothing back. An
erasure that stops there leaves records without a fence. In a plugin's space those are not taken for an empty space, and
a new fence is made around them only to delete them. An export lists the two records with the others.

**What a reader of an audience's space can learn.** They can list the two records. The bodies are empty and `first`
never changes. The other key is a time: when the last batch was made. The space's own revision tells them that already.

## Exceptions

- **A sign-in from before the fence.** Its permission names the space's collections one by one, so it may not write this
  one. The host refuses the batch and writes nothing, and nothing is sent again without the fence, neither a page's
  batch nor a relationship record or bookmark: the answer is `scope_missing`, and the member is asked to sign in again.
  Nor are copies made for others from the private page: without its fence ended, a late batch could still change it.

  **This ships only after the staging reset** that ends every sign-in there. Until every sign-in from before the fence
  has ended, a release with it stops those members from saving to their spaces, and from
  following, blocking or ending either.

- **The first batch of all, sent just before an account is erased.** The clean-up finds no fence to delete, so nothing
  in the space refuses that batch. The erasure revokes the grant right after the clean-up, and the PDS then answers 401.
  Between the two the batch can land. It leaves a card in the member's own private space, which nobody else can read, or
  an empty page in an audience's. A PDS that leaves tokens to another server (an entryway) may accept the old token
  until it expires. Every later batch is refused, as its fence is gone.

## The permission, and the order of a deployment

The sign-in asks for each space with its collections written out (`SPACES_SCOPE`), so **nothing has to be published for
the fence to work**. The PDS looks a space's lexicon up only for a permission that names no collections, or for a
permission set (`include:`). For ours it does so only to describe the space on its consent page, and goes on without it.

A grant keeps the permission it was given. A refresh does not add the fence; only a new sign-in does.

- **New sign-ins can fail for up to ten minutes after the deployment.** The PDS accepts only a permission that our
  client metadata declares, word for word, and keeps that document in memory for ten minutes. A PDS that read the old
  one just before answers `invalid_scope`, and the member is told the sign-in failed. Existing sign-ins go on. Each
  change of the permission has this effect.
- **Publishing the lexicons is separate.** When we do, the fence and the spaces that name it go out together, before any
  sign-in asks for a permission set or for a space without its collections. The PDS keeps a lexicon for five minutes
  before it looks again, so that change waits at least as long after publishing.

## Consequences

**Protection is complete only when every running API and worker image has this change,** and the member has signed in
since. An older image ends no fence, so a late batch of its own lands as before. Both kinds can work on the same space,
before and after a rollback: the older one never reads these records, and the page and the cards keep their keys.

A first publish to an audience is two commits instead of one.

Each read before a write to these spaces asks the PDS for one more list. Each batch carries two more writes, three the first
time, out of the 200 a batch may have. A close that finds the private copy already in place makes one private commit
more.

A card another app deletes while a save is on its way makes the host refuse that save too, with the same answer. It
reads as a conflict. The editor tells the member the card changed somewhere else and does not send it again. A move or a
publish reads the card or the space again and finds it gone.

Another app that writes the page in one of these spaces without ending the fence is seen only by the comparison of revisions. It can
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
- `@atproto/oauth-provider` 0.28.0, `lexicon/lexicon-manager.js` (when a lexicon is looked up), `client/client.js` (the
  permission must be declared), `client/client-manager.js` (the client metadata's ten minutes).
- [`space-fence.check.ts`](../../apps/api/src/libs/atproto/space-fence.check.ts): the cases above on a real PDS.
- [`space-grant.check.ts`](../../apps/api/src/libs/atproto/space-grant.check.ts): a real sign-in with and without the
  fence, and the batch that meets an erasure.
- [Lexicon Community](https://lexicon.community) and [Standard.site](https://standard.site), read 2026-12-22.
