# 0023. A pending change may remove access, never grant it

Status: proposed. Date: 2026-12-22.

## Context

Making a card or a page less open takes several writes: the audiences' spaces, the member's personal space, their public
repo, and the page level that Postgres decides by. The index then has to catch up. No transaction spans them. A write can be refused, land with its
answer lost, or be the last thing a process does.

Before this decision a change that failed part way left the public copy in place, and nothing that read the repo or the
index could tell that the member had closed it. A failed page change even put the wider level back. Both show people
what the member had asked to hide.

## Decision

We will record a change to fewer people in Postgres, in `app.page_narrowing`, before any other effect. The row holds the
member's DID, the card's key (empty for the whole page), the level asked for, a version, its state and, while it is
unfinished, the CID of the public version it started from. It never holds content.

- **It only removes access.** Every read by someone other than the member takes the stricter of the row and what the
  records say. No row, state or retry ever opens anything.
- **It does not wait for the member's PDS.** When the page or card cannot be read, the level asked for is compared with
  what others are shown: the index and the rows already here. A level for fewer people is recorded and in effect, and the
  page job writes it once the PDS answers. A level for more people records nothing, leaves a row already here as it
  is, and is refused as not saved. When what others are shown cannot be told either, the level is recorded as a limit,
  and the member is still told that it was not saved: the page may already say something stricter, which then stands.
- **Closing the page does not wait for its turn.** While another change to the page is under way, the new level is on
  record before the lease is asked for, so it holds at once. The change under way names the version it began with, stops
  at its next write and does not take effect afterwards. An opening records the level from before it as a row first and
  takes it away with its last step, so a process that dies halfway leaves the page as it was. Where the order of two
  choices cannot be told, the one for fewer people stays, and the member can open the page again.
- **The answer is what holds.** The member is answered after about 22 seconds at the latest, before web gives up. The answer
  names the change that is in effect and unfinished, or says that it was not made, or that this cannot be told yet when
  Postgres does not say in time. It never says that a change failed which still goes on. This is for the page's own level. One card's change still waits for the page's turn.
- **A failure keeps the stricter level.** Only the member asking again, through unset, lifts it.
- **Nothing is deleted on a guess.** A retry removes the public copy only while it still matches the private one. If
  either changed meanwhile, both stay, nobody else sees them, and the member chooses. A member who deletes the private
  copy during the change deletes the public one too only while it is the version the change started from.
- **It never locks the member out.** An unfinished change does not stop them reading their page, exporting it or
  deleting a card or the account. New content for a card still waiting to leave the public repo is saved once the card
  has moved, which the save tries first; when that fails the editor keeps the text and says so.
- **New content follows the stricter level.** What the member writes for fewer people is not sent to the public repo,
  and nothing is saved when the level cannot be read.
- **It works beside the recorded page level.** `app.profile_level` says what the page record held when it was last read,
  and decides who may open the page. A row here says what the member asked for since. A reader needs both to agree.
- **It fails closed.** When the table cannot be read, others get 503.
- **It retries itself.** Each unfinished row has its own due time and attempt count, and a sweep finds it.
- **A finished row keeps one repo revision.** The public repo's revision is read before the card is seen to be gone.
  Everything the index has at or before it stays hidden; anything later is new.
- **Deleting a card is the narrowest change.** It is recorded the same way, before anything is asked of the PDS, and the
  member is told that the card is hidden and not deleted yet. Where another try can help, because the PDS was away, the
  sign-in had ended or no answer came, the worker deletes the card, and only the version the member deleted. It stops and
  asks the member after a refusal, when the card has changed, or when its own try got no answer and the card is still
  there. The member then deletes it again or shows it again. Until one of these has happened the card stays hidden. Only
  a save refused because the card or page changed meanwhile puts the row back as it was.
- **A picture deleted from the library is held the same way.** One row names the picture's file and its library records.
  From then on nobody else is shown one of those records: a card is shown without the picture, and a card with nothing
  else, or whose text names it in a form unset cannot remove, is not shown. The worker tries again as for a card, also
  when a card changed meanwhile. After a refusal, or when such a text is in the way, the member deletes the picture
  again or shows it again. If it is their avatar, others see the generated one, and one they chose meanwhile stays. The
  copies for an audience are written without the picture. Once it is deleted, only cards from the public repo's revision
  before that or earlier stay without it, so another picture put under the same key later shows. For one
  put there before the deletion was over, the row keeps its CID, and a card that names that version shows it.
- **A card as open as its page goes with the page.** When the member opens the page while such a card's own change is
  unfinished, the card is opened with it, to whoever the page is for by then, as the member asked for both. Any other
  card's own change holds. When a page names fewer people for the card, which another app may have chosen since, it is
  not opened to everyone, and the member is asked.
- **A write belongs to its change.** Every write asks the page's lock first. Every public write names the head read
  before its change was recorded, and every move changes that head.

Pages, pictures and avatars are served with `no-store`, because a copy kept by a browser or a cache outlives any row. A picture
is served only to its owner, or with a card that shows it and that the caller is shown, also after a change has finished.

## Exceptions

- **Published again elsewhere.** After a change has finished, content the member publishes from another app is their own
  doing and shows. While the change is unfinished it stays hidden, and the member is asked.
- **A picture used twice.** A picture that another public card also shows stays public. One that only a record no page
  lists still uses stays in the public repo, but unset serves it to nobody else.
- **The member's own PDS.** It answers anyone directly until the public copy is deleted. Texts say "hidden on unset",
  never that something is gone everywhere.
- **The avatar in people search.** Its list can name an avatar whose deletion waits; its file is not served.
- **Accounts their host stopped serving.** They are hidden by their own rule (`appview.account`), not by a row here.
- **An edited card shows its old words** until the index hears of the new ones, normally within seconds. A row can only
  hide a card, so recording each edit would take the card away from everybody for that time.

## Consequences

Each read by someone else costs one more indexed query, and a second one when a signed-in member is shown cards kept
for signed-in members. A picture is asked for again on every view, and each time costs
a read of its owner's page.

The finished row keeps a card's key and a revision after the content is gone. It keeps no CID of what is gone, and no content. The rows
stay until the card is opened to everyone again or the account is erased. One row for each member then stays, which holds
only a version, so an answer already on its way can tell that something was closed and opened again.

A change to more people is in effect once the page record and the recorded level say so. When only the audiences' copies
fail after that, a row that holds nobody asks the worker to publish them, and the answer says that they are late.

A PDS can also take long to answer. What others are shown now is known without it, so a change to fewer people than that
is recorded first, and once more after the read, because every public write must name the head from before its change. A
page or card the index does not have yet is held only when the read has failed; until then others are shown it only if
the PDS answers them.

A change that finds nothing public left still commits the page record unchanged, to move the head. Followers of the repo
see that a commit happened, not what it was about.

An older API image does not know the table. A rollback therefore first finishes the unfinished changes
([staging guide](../../deploy/environments/staging/README.md)). If that step is skipped, the older image shows everyone the
public copy of each card or page whose change is not over, though its member was told it is hidden. The rows stay, and
apply again once the newer image is back.

A space accepts a delete whenever it arrives, so one sent by a process that then lost the lock could take the private card
after the move. [0024](0024-a-fence-orders-writes-to-a-members-spaces.md) orders those writes; it also says for whom
that is not complete yet. Nobody is shown more than before in either case.

## Alternatives considered

- **Delete the public copy first.** A failure after it loses the card. Rejected.
- **Put the wider level back on failure.** It shows people what the member just hid, and the write that puts it back can
  fail as well. Rejected.
- **Keep the state in the page record.** The record is public, so it would announce what the member is hiding, and it is
  the write that fails. Rejected.
- **Trust the recorded page level alone.** It knows a page's level and nothing about a card. Rejected.
- **Keep the CIDs of old versions.** A card can have had many, so the list has no bound, and it keeps a trace of each
  deleted version. One revision covers them all. Rejected.
- **Always keep a private copy when publishing.** It would change where every card is stored, for a loss that
  [0024](0024-a-fence-orders-writes-to-a-members-spaces.md) closes without that. Rejected.

## Revisit when

The retries move to BullMQ, the index gets replay protection of its own, or spaces accept a conditional write.

## Sources

- [AT Protocol repository specification](https://atproto.com/specs/repository): each commit has a revision (`rev`) that
  only increases.
- The `com.atproto.repo.applyWrites` lexicon: `swapCommit` guards one commit to one repo.
- `@atproto/pds` 0.6.0, `actor-store/repo/transactor.js` and `actor-store/space/transactor.js`: the head is compared
  inside the write's transaction; a space batch takes no head.
- [RFC 9111, section 5.2.2.5](https://www.rfc-editor.org/rfc/rfc9111#section-5.2.2.5): `no-store`.
