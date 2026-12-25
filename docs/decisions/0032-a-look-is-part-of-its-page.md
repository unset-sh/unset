# 0032. A look is part of its page

Status: proposed. Date: 2026-12-23.

## Context

A member's look, an accent colour and a pairing of typefaces, is a record of its own (`sh.unset.actor.style/self`) beside
the page it dresses (`sh.unset.actor.page/self`). Both are public, belong to the same page and are edited by the same
member. Kept apart they need two reads for each visit, a second permission at sign-in, a second store with its own rules
for older versions, and an entry each in the index, the export and the erasure.

## Decision

- **The page carries the look.** We will keep it in the page record's optional `style`, with the same two fields and
  the same names. It is read whole: a page with a `style` takes nothing from the earlier record.
- **The earlier record is read while the page has none.** A page without a `style`, and an account without a page, show
  the look in `sh.unset.actor.style/self`, as before. When the page itself cannot be read, the look is the default,
  never the earlier one, which may have been replaced.
- **A look needs a page.** A member without one is asked to add a first card, or to choose again who sees a page that is
  gone, and nothing is written. Creating a page for a colour would publish something they did not ask for, and writing the
  earlier record would keep the second store alive. Nothing writes the earlier record any more, so sign-in asks only to
  delete it.
- **A save writes only the look.** The page's level, cards and unknown fields go back as they were read, in one commit
  swapped on the repo's head, under the page's lease. When the repo moved meanwhile, the save reads again and compares.
- **A look's version is the CID of the look, not of the page.** Moving a card in another tab is no newer look, and a
  changed look is a conflict, as before.
- **A look that moves leaves nothing behind.** The commit that puts a look in the page deletes the earlier record, when
  the member's grant allows it. Left there, an old look would show again once the page is deleted, for good.
- **Old copies of the API stop first.** One from before this decision saves into the earlier record, which nobody
  reads once the page carries a look, so the member's save would be lost. The K3s manifest names this with the member
  locks ([0026](0026-long-work-holds-a-lease.md)); on Compose and Coolify it is done by hand. Going back needs a
  version that reads both places: an older one shows the default look for every look saved since.
- **Readers come before writers.** The earlier record goes only when every reader and writer in use knows the page's
  `style`. No job rewrites members' repos.

## Exceptions

A community's page may carry a `style` under the lexicon. unset neither shows nor writes it, and keeps it when an admin
edits the page.

## Consequences

- An app that reads only the earlier record shows no look for a member whose look is in their page.
- A page that is deleted takes its look with it. Only a member whose grant could not delete the earlier record sees that
  one again.

- A member who has the earlier record and no page still shows that look, and changes it once they have a page.
- Reading, moving, exporting and deleting the earlier record stay for as long as members' repos may hold one. Those repos
  are the members' own, on any server, so no reset of unset's data removes them.

## Alternatives considered

- **Keep the separate record.** Nothing to move, but every cost under Context stays.
- **Keep the choice in the browser until there is a page.** Nicer for the member, and can be added later without touching
  stored data.
- **Write both.** Two records that can disagree, with no rule for another app's change to one of them.
- **Take the page record's CID as the version.** Simpler, but every card moved in another tab would refuse the look.
- **Move every look with a job.** It would write to members' repos without them asking for anything.

## Sources

- Lexicon evolution: a new optional field is compatible (<https://atproto.com/specs/lexicon#lexicon-evolution>).
- `com.atproto.repo.applyWrites`, `swapCommit`: <https://docs.bsky.app/docs/api/com-atproto-repo-apply-writes>.
