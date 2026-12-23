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
- **A save writes only the look.** The page's level, cards and unknown fields go back as they were read, in one commit
  swapped on the repo's head, under the page's lease. When the repo moved meanwhile, the save reads again and compares.
- **A look's version is the CID of the look, not of the page.** Moving a card in another tab is no newer look, and a
  changed look is a conflict, as before.
- **Readers come before writers.** The earlier record goes only when every reader and writer in use knows the page's
  `style`. No job rewrites members' repos.

## Exceptions

A community's page may carry a `style` under the lexicon. unset neither shows nor writes it, and keeps it when an admin
edits the page.

## Consequences

- An app that reads only the earlier record shows the look that was chosen last before the page carried one.
- While a rollout has servers from before this decision, a look saved through one of them is not seen on a page that
  already carries a `style`. So the release that writes it into pages follows the one that reads it.
- A page that is deleted takes its look with it. Until the earlier record goes, that one then shows again.

## Alternatives considered

- **Keep the separate record.** Nothing to move, but every cost under Context stays.
- **Write both.** Two records that can disagree, with no rule for another app's change to one of them.
- **Take the page record's CID as the version.** Simpler, but every card moved in another tab would refuse the look.
- **Move every look with a job.** It would write to members' repos without them asking for anything.

## Sources

- Lexicon evolution: a new optional field is compatible (<https://atproto.com/specs/lexicon#lexicon-evolution>).
- `com.atproto.repo.applyWrites`, `swapCommit`: <https://docs.bsky.app/docs/api/com-atproto-repo-apply-writes>.
