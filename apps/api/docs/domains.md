---
title: "How the API domains behave"
description: "The contracts behind the profile, plugin, chat, image, trust and account domains: commit rules, token and ticket lifecycles, new-member limits and erasure order."
params:
  doc_kind: reference
---

This page records behaviour of the product rules in `src/modules/<feature>/`, and of chat's in `src/domains/chat/`, that a single file's name and types do not show. The
source files carry a one-line header and point here for the longer contract.

## Who may do what

`may(principal, action, resource)` (`src/shared/authz`) answers `allow`, `deny` or `unavailable`, and anything but `allow`
is refused. It decides about a member's profile, their account and each plugin they installed. The answer comes from one
read of Postgres (`libs/postgres/authorizer.ts`):

| Fact                                     | Where it is kept                                                 |
| ---------------------------------------- | ---------------------------------------------------------------- |
| Who owns a profile and an account        | `app.member`, a view of Better Auth's account rows               |
| Whose account is erased, or being erased | `app.erased_member`, `app.erasure_pending`                       |
| Who has not agreed to the terms          | `app.awaiting_agreement`, a view of Better Auth's users          |
| Who sees a page: everyone, or signed in  | `app.profile_level`, once the page's own record has confirmed it |
| What a plugin may do for a member        | `app.plugin_installation`: enabled, and the operations it holds  |

- **A missing fact denies.** A read that fails or takes longer than half a second is `unavailable`.
- **The page record on the member's PDS decides who sees a page.** The recorded level never opens more than it, and
  `app.page_narrowing` only removes access ([how a level is written and closed](../../../docs/trust-boundaries.md#who-decides-who-may-read-a-page)).
- **Writing a level:** take the page's lease and ask `readingNow` before reading the page. Fewer people is recorded before
  the page record is written, more people after it.
- **A PDS in an older state than one known here**, as after a restore, only takes away. The page job then lowers the
  recorded level or keeps it, shows no card or copy to more people and ends no unfinished change. A later commit does not
  end that by itself ([a repo put back to an earlier state](#a-repo-put-back-to-an-earlier-state)). A plugin that asks for
  another member's profile goes by the recorded level alone.
- **Whatever shows part of a page to someone other than its owner** asks `mayOpen` in `shared/authz/public-page.ts` first,
  a page for followers, friends or chosen people included. It also decides for people without an account here.
- **Until a member has agreed to the terms** they read other people's pages as a visitor does, after their first sign-in
  as after coming back from an erasure. Web asks them before anything else, but the API answers without web too. Newer
  terms take nothing away.
- **Every permission is written out** in `shared/authz/test-permission-cases.ts`, allowed and denied.

Organisations, roles and communities have no permissions here until a feature writes them. Alex's rules for them
(2026-11-30) hold: a grant on an organisation's object counts only for that organisation's members (no outside guests
for now), and an object's or role's organisation is fixed once created. Open question for Alex: must community
moderators be members of the community's organisation?

## Profile cards and the page commit

`own-documents.ts`, `page-commit.ts`, `save-content.ts` and `card-visibility.ts` implement the owner's editor save.

### Visibility levels

Profile visibility (`public`, `signed-in`, `owner-only`) has two levels (Alex, 2026-12-02): the main page's, and each
card's own (`sh.unset.actor.page#cardRef` `visibility`). The stricter wins. Public cards stay in the member's repo.
Private ones live in their personal space (`sh.unset.space.private`, `libs/atproto/pds/space-repo.ts`), read with the
member's own grant. `GET /users/:actor/profile` stays public to call and decides per caller through `may()`: `read` for
a page that is not public, `read_signed_in` for a card marked for signed-in members. The name, avatar and description
stay public on the network.

### One save is one commit

The signed-in member's cards are listed whatever their visibility. Every kind this version knows (`card-kinds.ts`) can
be placed, deleted and given another surface. Markdown cards have their text written, and every other kind its
content (`save-content.ts`). The route has already required `may(update)` on the caller's own profile.

`com.atproto.repo.applyWrites` is the commit. Each write is a whole record or a delete, and a card whose content and
surface did not change is omitted. The page record is rewritten only when its entries change: a card added or deleted,
or a named card moved or laid out anew. A missing card is a conflict, not a create.

The save is a compare-and-swap on the repo commit (`com.atproto.repo.applyWrites` has a `swapCommit` and no
per-record swap). The head is read first, then the page and cards, and the commit is refused if anything was written
to the repo in between. The editor's CIDs are compared against those reads, so a card changed since the editor opened
it is a conflict, and the page is rewritten from the copy the swap protects, its visibility included. A delete names
the CID too, as do a place-only entry (orders or lays out a card without its content), a restyle (changes only its
surface) and a content write.

A new card may name its record key (`key`, a TID, which atproto lets the writer choose: atproto.com/specs/record-key).
The editor chooses it once per card, so a create sent again after its answer was lost cannot make a second card. A key
that already holds a card, on the page or not, in the repo or in the personal space, is a conflict: the API cannot tell
whether that card is this editor's, or was changed since, so it never writes over it. So a create reads its key in the
store the card would not go to, and the commit's own read covers the other one. When that store gives no answer, the
card is left unsaved.

There is one exception. A sign-in without the permission for the personal space gets `scope_missing` there, and a create
for the repo goes on without that look, since otherwise such a member could save nothing. This sign-in can have made no
card in the space. An earlier one of theirs may have, under the same key: the card is then in both stores, and nothing
in this save can see it.

The editor reads the page, finds
its card by the key and saves what is left as an edit on that card's CID. A new card without a key is refused.

The PDS answers a create at a taken key with a 500, as it answers its own faults. So when a commit gets no clear answer
and it made a card under a chosen key, that key is read once more. No card there means the commit, which is all or
nothing, did not land: its cards are reported as unsaved. Anything else is a conflict, and the editor reads the page.

An entry that writes words, items or pictures says in `audience` whom the editor showed as reading them: the card's own
level, else the page's. The save compares it with the card's level now, unfinished narrowings included, before anything
is uploaded or written. When more people would read it, that entry is refused (`audience_widened`) and the others go on.
The CID cannot do this: it is a hash of the record, so a card moved between the personal space and the repo keeps it. An
entry that names no audience counts as shown to the member alone. A move, a surface or a delete carries no new words and
needs none.

The CID does not show a move either: a card's place is on the page. An entry that changes a stored card's layout
therefore says in `from` where its editor may find the card: where it opened it, and where a save of its own with no
answer yet may have put it. A card found anywhere else is a conflict, and nothing of that entry is written. An entry
without `from`, from an editor opened before this, places the card wherever it is.

Each store's commit is built on the page that comparison read, so a level another app gives a card in between is a
conflict. When the save itself moves a card into the space first, it reads both pages again and compares every entry
again. The page's own level is in the repo's page record, which a commit to the space cannot name: another app may change
it in the moment before a private card's commit. Those words then stay in the space, for the people that change lets in.

### Page entry order

The save names some of the page's cards, in the order the editor shows them, and the new ones. The places the named
stored cards hold (each card's first entry) are taken in page order, and the named cards fill them in the save's
order. When the save adds cards, the ones left over go after every other entry. An entry the save does not name
(another card kind, another account's address, a card added elsewhere, a second entry for a card, a card whose draft
conflicted) keeps its place, so a save cannot move what the editor did not show. A deleted card's entries are all
removed first. A stored entry is kept as it is unless its layout changes, and then only `layout` is replaced.

### Content writes

A content write is the new value of every field the owner's read shows, so a `show`, icon or preset value this
version does not know is replaced. A field of an item, button or image this version does not know is kept from the
stored entry with the same identity (a link's or button's address, a project's title, an image's record), so another
app's nested metadata survives an edit; an entry the save removes or re-addresses loses it.

- A link, and a project item's address, that is not http or https is dropped, as the read drops it.
- Kept as stored: the record's other fields (surface, `createdAt`), the content's other keys, and contact buttons of a
  kind this version does not know, after the written buttons in their stored order and counted toward the lexicon's
  limit.
- An image use must name a library image (uri and CID) already on the card or [another of the member's
  own](#pictures-of-a-moved-card), or a draft the same save publishes. Pictures are reordered, removed or given another alt text or crop.
- A pictures, projects or article card's `labels` (nudity, sexual, porn, graphic-media) are the record's self-labels,
  for the whole card as a Bluesky post's are: the write sets them, and a body without them removes them. Readers get
  only the values they know; web blurs or hides the card's pictures by each viewer's choice (Settings › Privacy).
- A picture is listed once. A pictures card stored with the same picture twice refuses every change that keeps both
  (`image_repeat`) until the duplicate is removed.
- Content the editor sends back as it read it writes nothing.
- The whole record is then validated with the lexicon's generated code, and its first issue names the refused field.
  Rules the lexicon leaves to readers or this app are checked first: link scheme, a plain email address, and a new
  image. A crop is checked against the lexicon only; one that does not fit the image's pixels is drawn as the full
  frame by readers.

### Changing who sees a card

A card is stored where its level puts it, against the page's own level (`visibility.ts` `cardVisibility`): a public
card in the member's repo, any other in their personal space. A change within one store rewrites only the card's page
entry. A change across stores writes the card and its entry in the new store first, then deletes them from the old
one, so a failure part way leaves the card in both places, never in neither.

#### Changes to fewer people

Making a card or a page less open takes several writes, in stores that share no transaction. If one fails, a reader of
the store it missed would still find the card open. So the change is recorded in `app.page_narrowing` before anything
else (`narrowing.ts`, [decision 0023](../../../docs/decisions/0023-a-pending-change-only-removes-access.md)). While it is
there, every read by someone else takes the stricter of the recorded level and what the records say: a card with an
unfinished change leaves the page before its content is read, and its picture goes with it.

This diagram follows one public card that its owner makes visible to themselves only. Arrows are calls at run time.

```mermaid
sequenceDiagram
    actor M as Member
    participant A as API
    participant P as Postgres
    participant S as Member's spaces
    participant R as Public repo
    participant W as Page job
    M->>A: Show this card to me only
    A->>P: Take the page's lease, record the change (moving)
    Note over A,P: From here nobody else is shown the card
    A->>S: Withdraw the audiences' copies
    A->>S: Write the private card and its page entry
    A->>R: Delete the public card, its page entry and its pictures
    A->>S: Check the private card is there, or write it again
    A->>S: Publish what each audience may still see
    alt every write landed
        A->>P: Mark the change settling
        A-->>M: 200
    else a write failed or its answer was lost
        A->>P: Queue the page
        A-->>M: 200, unfinished: moving
        W->>P: Take the lease, read the change
        W->>S: Repeat what is missing
        W->>R: Delete the public card if it still matches
        W->>P: Mark the change settling
    end
    W->>R: Look for the card once more
    W->>P: Mark it finished, with the repo's revision
```

For the whole page the record comes before the lease when another change has it (`level-turns.ts`), so closing a page
never waits for an opening under way, and that opening stops.

The record hides the card before the first write that can fail, so a failure delays the clean-up and never the privacy.
It moves through these states:

| State      | Meaning                                                                                  | Ends when                                               |
| ---------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `moving`   | Writes are left at the PDS or in an audience's space                                     | The page job, or the member asking again, finishes them |
| `settling` | Every write landed; the public repo is still to be seen without it                       | The job has looked                                      |
| `conflict` | The copies differ, it was opened elsewhere, a deletion failed, or an old version is back | The member chooses a version or a level, or deletes it  |
| `finished` | Only versions the member opened since are shown                                          | Never by itself; the next change of that card uses it   |

What a row in `app.page_narrowing` means to a reader who is not the owner, by its key (`card`) and state:

| Key                                | State              | What it does                                                                                                              |
| ---------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| A card, or the whole page (empty)  | All but `finished` | Holds it to `level`, whatever version is read                                                                             |
| A card                             | `finished`         | Hides every version but the one opened here (`source_cid`) and one Tap saw written after `rev`                            |
| The whole page                     | `finished`         | Holds a page for more people than `level` to it, unless Tap saw that page written after `rev`                             |
| `BEHIND`                           | `finished`         | Nobody by itself. The repo was seen behind revision `rev`, when its page was at `level`                                   |
| A deleted picture (`narrowing.ts`) | Any                | Hides the picture on every card; once `finished`, on versions not seen being written after the revision kept with its key |
| `REOPENED`, `ENDED`                | `finished`         | Its version tells a reader on the way that something opened again, or ended                                               |
| `SENT`                             | `finished`         | Nothing. It names the repo head the last commit was built on, and no reader is given it                                   |

`rev` only goes up. When a change finishes, it is the repo's revision, or the latest one the index knew of that card, page
or the account's last delete if that is later: a repo that was put back answers with an earlier one.

**A commit that got no answer can still land.** Each commit to the public repo names the head it was built on
(`swapCommit`), so it can land for as long as that is still the head, and never after. `repo-head.ts` `noted` keeps that
head before the commit is sent, and sends nothing if it cannot be kept. A choice of anyone but everyone, a deleted card,
page or picture, and the end of a change (`settling` to `finished`) all wait for `endLateWrites`: if the repo is still at
the kept head, its page is committed again as it is, or without a page the profile, which moves the head. An ordinary
save costs no such commit, because its own commit moved the head. When the head cannot be moved, the member hears that it
is not done and to try again, and nobody else is shown the card meanwhile.

**Three rules together** decide what one pass of the page job may do. It first asks how new the public repo is
(`put-back.ts` `lookAtRepo`). A repo behind what is known here only narrows: nothing opens and nothing is copied. Its
head is not moved, because committing the old page again would make it the newest one. What the job still deletes there
does that too, so what is in doubt is put on record before any commit is sent. Once the repo is not behind,
the pass ends the personal space's fence before it reads the page to copy it (`refuseLate`), and moves the public head
before it calls a deletion or a change over (`endLateWrites`). So the two stores are each closed to batches from an
earlier turn before anything read there is relied on. One test needs all of it: "batches of an earlier turn to the repo
and the space" in `page-job.integration.test.ts`.

- A member with neither a page nor a profile in the repo has nothing to commit, so there it stays not done while the head
  is the kept one. Neither is made again for them, since they or another app deleted it. What waits for it answers
  `page_gone`, not that their server is away: trying again does not help, and choosing in Settings › Privacy who sees the
  page makes one, after which unset finishes the rest by itself.
- A commit sent by an API from before this note has none, so it is not waited for.

#### A repo put back to an earlier state

A member's PDS can be restored from a backup. What they closed or deleted since is then public in their repo again, and the
next save, whoever's, gives the repo a later revision than any known here. So a later revision proves nothing.

Others are shown only what is **proven to be wanted**: the member opened it in Unset, or Tap saw it being written after the
last thing known against it. Everything else stays as closed as it was, and the member is asked once, at the card or in
Settings › Privacy (`conflict` with `putBack`). `narrowing.ts` `isCurrent` is that rule, and the visitor's read, the page job
and our own saves all ask it:

| What something here says                         | A public version counts                                                                      |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| It is read from a repo behind what is known here | never; this comes first                                                                      |
| Nothing about it                                 | always, so an index made anew hides nothing that nobody closed                               |
| It was closed or deleted here, at revision R     | when Tap saw it written after R                                                              |
| The member opened version V of it here, at R     | when it is V and has been there since R or before without a break, or as in the line above   |
| The repo was seen behind revision R (`BEHIND`)   | when it has been there since R or before without a break, or when Tap saw it written after R |

(One test for each line: `proven-version.test.ts`.)

- **"Without a break"** is `appview.record.since_rev`: from which revision on the index has had this very version. It stays
  while the version does, and a deletion or another version ends it, so what the member opened does not count for the
  same version that comes back later. `rev` cannot say this, since a comparison moves it on. A version the index has not
  got yet counts as long as the index has not come further than R; after that it would have it.
- **"Saw it written"** is `seen_live`: Tap's own word, its `live` flag, never a guess from the time. It is false for a repo Tap reads as
  a whole, for what a comparison corrects, and for a record its PDS only confirms. An event sent again keeps what it said at first
  (`libs/tap/event.ts` names the source).
- **R moves only by what the member does here.** A repo that is put back again while something in it is in doubt keeps its first
  R. Only the level its page is held to follows a page that is proven.
- A repo is marked as behind before anything is sent to it (`put-back.ts`: `lookAtRepo` for the page job, `beforeCommit` for every
  commit). The mark ends when the repo is at the very revision R, so that a PDS that was only slow costs no question, or
  once every card in it was looked at and none is in doubt.
- With both a choice here and a mark, the later of the two limits the page. Until the choice is known to be the later one,
  the stricter level does: another app may have closed the page after the member opened it here.
- What could not be looked at, or what the index has not got yet, is not called done: the page job tries again, as for
  anything else that is left. A card that a comparison confirms or puts right has the page looked at once more, also when
  a look is under way.
- A picture deleted here follows the same rule without a question: a card shows what is under its key again only in a version
  Tap saw being written after the deletion (`card-pictures.ts` `withoutGone`), or when it names the version put there since.
- A deleted picture that was the avatar is not the avatar again without that proof. The member sees what others see, their
  generated avatar. The next save of the profile in Unset leaves the picture out of it (`withoutGoneAvatar`), so a new name does not
  bring it back. Choosing the same picture again commits the profile although nothing in it changed, since a server
  makes no commit of a record it is given unchanged. A save that comes before the index has heard of that choice is
  answered `pds_unreachable`.
- Closing a page or a card, or deleting a picture, commits the profile as it is when the member has no page
  (`repo-head.ts`). That would count as seen being written, so such a commit leaves out an avatar that was deleted
  (`leavingOutGoneAvatar`). While nobody can tell whether it was, nothing is written and the change waits.
- What is asked is written in one step. A process that stops in the middle leaves nothing another one would carry out.

What this does not do:

- **Whoever reads the member's PDS directly sees what is there.** Another app, or anyone who asks the server, can read the
  old public copies from the moment it was put back until the member closes or deletes them again. Unset hides them only in
  Unset. It does not delete them by itself, because it cannot tell whether the member wants them.
- What only another app closed or deleted cannot be told once the repo has moved past the revision known here before
  anything here looked at it, if the index has no record of it any more.
- A new version by another app of something closed here is hidden until Tap reports it, normally some seconds. If Tap
  only finds it with the whole repo, after a gap or in an index made anew, the member is asked once. So they are about a
  card they had closed and opened again in Unset, when the index is made anew.
- On a database from before this rule nothing says which records were seen being written. A page or card that was closed
  here once and is public again is held as it was closed, and its member is asked once, by the page job right after.
- An avatar chosen again while Tap is told to read that repo anew is not seen as it was written, so it is not shown. The
  member sees that too, and choosing it once more shows it.
- A card in a space that names an earlier version of a deleted picture's record, from before another app changed that
  record, is not known to mean it.
- If another app writes a restored page, card or profile again, that is a new public version like any other, with the
  avatar and the pictures it names.
- The member's own page still shows them a deleted picture in a card that was put back. Nobody else is shown it.

#### More about unfinished changes

For example, a member hides a card and the PDS stops answering before the public copy is deleted. The member gets
`unfinished: "moving"` and sees the card as private. A visitor's next page has no such card, though the public repo
still holds it. The page job tries again after 30 seconds, then waits longer each time, up to about an hour, and does not
give up.

A second example: the PDS is away when a member with a public page chooses their followers. The page cannot be read, so
`changeUnread` (`narrowing.ts`) compares the choice with what others are shown now, by the index and the changes on
record (`libs/atproto/public-profile.ts` `shownLevel`):

| The choice, against what others are shown | Recorded | The member gets                    | Others                                       |
| ----------------------------------------- | -------- | ---------------------------------- | -------------------------------------------- |
| As many people or fewer                   | yes      | 200, `unfinished: "moving"`        | held to it at once; the page job writes it   |
| More people, or `public`                  | no       | 503, not saved                     | as before; a stricter change on record stays |
| Cannot be told                            | yes      | 503, not saved: choose again later | held to it at once, or to a stricter page    |

The last row happens when nobody can say what the page holds, for example when the index never had it. The record can
only close the page, so it is kept, and the page job ends with the stricter of the two. A later choice of more people,
made once the PDS answers, replaces it as any other. A card's own level follows the same table
(`card-visibility.ts` `recordUnread`).

- A failure never puts the wider level back. The member's next choice does, once it has finished.
- The copy left behind is deleted only while moving it again would make exactly the private copy
  (`card-visibility.ts` `sameCard`). Otherwise both stay, nobody else sees either, and the editor shows the member both.
- `PATCH /me/page` and the card's own route answer 200 with `unfinished: "moving"` when the change is recorded but a
  later step failed: it is in effect, and the page job finishes it (`finish-narrowings.ts`). A request works on a page for
  at most five minutes. The cards it has not moved by then are left to the job in the same way, counted in `unmoved`.
- A card only the member can settle (`conflict`) is not tried again. While the repo still has a copy of it, anyone can
  read that copy and its pictures outside Unset, so `PATCH /me/page` and `GET /me/page` count such cards (`undecided`),
  and Settings and the editor say so.
- The cards of a page closed to fewer people leave the repo in one commit, so other apps stop finding them at the same
  moment. The space holds every private copy before that commit, so whatever stops it, each card is in one of the two
  (`card-visibility.ts` `closeTogether`). A card with the member's own pictures, one with two versions and one with a
  change of its own go one by one, and so does every card of a page opened to more people.
- Both answer 200 with `late: true` when a change to more people is in effect but the copies for followers, friends or
  close friends could not be published. They are [owed](#copies-the-audiences-are-owed) by then, so the page job
  publishes them and nobody has to save again.
- Taking someone off the close friends list is not such a change. The list is on the member's PDS and nowhere else, so
  it fails while that PDS is away. The person can read nothing kept there meanwhile, and stays on the list until the
  member removes them again.
- A finished change keeps the public repo's revision (`rev`), and the CID of the version opened since. An old event
  delivered again stays hidden whichever version it carries, and content seen being published later shows.
- A page or card the index has not got, or doubts, is read from the member's server. While that server is behind the latest
  revision known here, a card is left out. A page is held to the level it was closed to, or is 503 when none is on record,
  since an older state may have had it open.
- A change is finished only when the repo answers that it has no record under that card's own key. A record that breaks
  the lexicon, or that the page no longer names, still counts: it moves with its page, or the change becomes a
  `conflict`. One that cannot be read leaves the change `settling` for the next turn.
- Deleting a card is recorded before anything is asked of the PDS (`own-documents.ts` `holdDeletes`), with the version the
  member deleted. Nobody else sees the card from then on. How it ends:

  | What the PDS did                                 | The row                     | What happens next                                           |
  | ------------------------------------------------ | --------------------------- | ----------------------------------------------------------- |
  | Deleted it                                       | `settling`, then `finished` | Nothing                                                     |
  | Was away, or the sign-in had ended               | `moving`                    | The page job deletes it, also right after the next sign-in  |
  | Gave no answer, or one that proves nothing       | `moving`                    | The page job looks, and deletes it once if it is there      |
  | Refused: a broken request, a missing permission  | `conflict`                  | The member deletes it again or shows it again               |
  | Refused, as the page had changed                 | as before the deletion      | The save is a conflict, and the editor reads the page again |
  | Has no such card, and was not asked to delete it | `settling`, then `finished` | Nothing for the member; the save lists nothing as undeleted |

  The job (`card-visibility.ts` `finishDelete`) asks the member instead when the card is no longer that version, or
  when its own try got no answer and the card is still there. The save's answer lists such deletions in `undeleted`, with
  `again` while the job goes on, and `GET /me/page/documents` marks the card `deleting`. Words in the same save stay in
  the editor until a try succeeds. An edited card shows its old words until the index hears of it.

  A row says until its first delete is sent that no server was asked (`unsent`). It stays also when no store has the
  card: another app may have deleted a real one, and the index may hear of an older version only later, which the row
  then hides. At most 200 such rows are kept for a member, finished ones too, as many as both their pages have places.
  Past that only a card a store still has can be deleted; for any other the answer is 503 `busy`, and nothing of that
  save is done. A deletion whose row something else changed before it was sent is not sent (`conflict`).

- A card whose own level is its page's, or everyone, is kept in by the page alone. When the page opens while that card's
  change is unfinished, the card goes out with it (`card-visibility.ts` `rehomeCards`), unless a page names fewer people
  for that card: the member is asked then (`conflict`), as another app may have chosen that since.
- The member's own list, and their own view of their page, read the repo and the space at their server, and a card may
  move between them meanwhile. Both are read again until the space did not change during a read (`owned-stores.ts`), for
  at most five reads and 15 seconds; then the answer is 503, never a short list. A sign-in that may not read the space
  gets no list but `scope_missing`, and the editor asks for a new sign-in. A save names the cards it changes, so one
  made from an older list leaves every other card as it is.
- If Postgres cannot say what is unfinished, everyone but the member gets 503.
- Everyone but the owner gets the places their cards take on their own (`public-page.ts` `placedAlone`, by the function web
  draws with), not the stored ones, whose gaps tell of cards kept from them. One limit stays: the public cards' stored
  places are in the page record of the public repo, and those of an audience's copies in its space, where anyone who may
  read that record finds the gaps.
- A request already on its way when the member closes a page or card does not show what was closed. Before anyone else is
  answered with cards or a picture, one statement asks Postgres whether a change began since the page was read, whether the
  owner's account is gone or inactive, and whether the reader's became inactive (`modules/profile/visible-cards.ts`
  `narrowedSince`). That statement is the moment that decides: a change committed after it applies to the next request. If so, the page is read once more; a second change, or no
  answer, is 503. A finished row stays for this too. When the page or card is open to everyone again,
  the member's `REOPENED` row gets a new version, so a close and a reopening in between are seen as well.
- The account's standing and its profile, page and look are one query to the index (`libs/postgres/appview-index.ts`
  `open`). Unfinished changes are read before it, so a record that is open again never comes without its change. The
  cards are asked after it: one kept for fewer people leaves the list before anything of it is read.
- That last question also covers someone who was let in by something that has ended since: ending it gives the page a new
  version, which stays ([what a member ended](libs.md#what-a-member-ended)). The owner's PDS asks its member list only
  when it gives out a space credential, and `libs/atproto/space-reader.ts` keeps one for a single request.
- Taking the public copy away never writes over a private one. If another app changed that copy and took it off the page
  meanwhile, it goes back on the page with its new content, and the member is asked who sees it.
- What the member writes for fewer people is not sent to the public repo. A new card goes where the page's level puts
  it, held to an unfinished change. A card that is not public any more but has not moved yet is moved before its new
  content is saved; if it cannot be moved, or the level cannot be read, the save answers it as `unsaved` with `stopped`
  (`own-documents.ts` `saveOwnedPages`). A sign-in without the permission for personal spaces is one such case: the
  member is asked to sign in again.
- A page that is missing, or names no level, opens nothing by itself. Only a save with `firstPage` makes a page around its
  cards: the editor sends it when `GET /me/page/documents` said `noPage`, which means no page in the repo or the space and
  no unfinished change to the page's level. Any other save that finds no page is a conflict and writes nothing but its
  deletes; the member makes a page again by choosing who sees it. A private card asked to follow such a page stays private
  (`card-visibility.ts`), and so does the private one of two versions when the member keeps it.
- The page job never makes a page. A change to who sees one that is not there waits for the member (`conflict`): the page
  was deleted meanwhile, or it was their first choice and its page was never made. The job does not try it again, and it
  counts as unfinished, so no first page is made until they choose who sees it.
- One limit stays: a first save (`firstPage`) says only that its editor found no page, so a tab still open from then makes
  one even if a page was made and deleted elsewhere since.
- When a page takes its cards along, or a move is tried again, each card's own level is read again with the card, on both
  pages, and the one for fewer people counts. The page's level only decides where the card goes: an own level that makes
  no difference on a closed page is kept, since the page may open again. A change another app makes after that read and before the write to the other store is not seen: the two stores
  share no commit.
- Moving or deleting a card makes no page in the repo. Where a move has to move the repo's head and there is no page to
  write again, it writes the profile again as it is, and so does the page job for a page that has gone (`repo-head.ts`).
  The scan rule `page-made-on-purpose` keeps every other write of a page to an update.
- A new card is not made at the key of one the member deleted here, whose row in `app.page_narrowing` stays (`finished`):
  it is an earlier save sent again, and so a conflict. So every new card names its key. Asking who sees a deleted card
  does not replace the row (`page-narrowings.ts` `begin`), unless another app has put a card there again. A card another
  app deleted leaves no such row.
- That choice and the write belong to one revision of the repo. The save names the head read before the page it was
  judged by, so when another app closes the page or a card in between, the PDS refuses it and the member is asked to
  reload.

One process at a time changes a member's page, under a lease in Postgres (`page-lease.ts`,
[decision 0026](../../../docs/decisions/0026-long-work-holds-a-lease.md)). A write outside a lease is refused. Each write
asks first whether the lease is still held, and each request that writes asks again as it leaves, after any token renewal
and when it is sent a second time (`write-check.ts`). A page that stays busy for five seconds answers 503 `busy` with
`Retry-After`. A public write also names the repo head it was built from, and every move changes that head, so
the public repo refuses a write from a process that lost the lease. A space has no such check. So each batch to the
personal space or an audience's that changes the page there, its cards or their pictures also ends a fence record and
makes the next (`libs/atproto/pds/space-fence.ts`,
[decision 0024](../../../docs/decisions/0024-a-fence-orders-writes-to-a-members-spaces.md)).
A delete, an edit or a layout that arrives after a later batch is refused whole, and the caller reads the page again.
Before a card's other copy goes, the page of the copy that stays is written, which ends the fence every older batch was
built on.
Before copies for an audience are made, the turn ends the personal space's fence as well, unless its own save has just
done so. A save that outlived its turn then cannot change the page after it was read.
A change to one card that is answered `busy` has begun nothing, so a card the member wanted to close stays as visible as
it was. Only the whole page's level holds before its turn (`level-turns.ts`). It also stops what has the turn: a save, a
card being opened or a change to a picture asks before each write whether the member chose again who sees the page, and
then writes nothing more. A save answers its drafts as `unsaved`, so the editor keeps them. Neither waits long for the
other: a change to fewer people is in effect at once and answered after about five seconds without the turn, and a
save gives the turn up at its next write. A write already sent cannot be called back; the closing then takes it out of
the public repo. The profile and the look are public on a closed page too, so they are not stopped.

A batch goes with the fence or not at all. A member whose sign-in is older than the permission to write the fence saves
nothing in a space: the answer is `scope_missing`, and they are asked to sign in again. Their turn also takes the page's
lock, which a sleeping process keeps, before it reads anything, and a turn that can write the fence waits until nobody
holds it (`libs/postgres/page-turns.ts`). An API image from before the fence takes neither. After taking the
public copy away, the move therefore looks for the private card once more and puts it back if it is gone. The first
publish to an audience starts with an empty page, so that taking copies away always meets something to end
(`modules/page/audience-copies.ts`). The member's editor reads the page, its cards and their pictures by name, so the fence never
shows there.

These rules cover what unset shows. The member's own PDS answers anyone directly until the public copy is deleted, and
another app may keep what it has already read.

The behaviour is tested by interrupting each step in
[`unfinished-narrowing.integration.test.ts`](../src/app-tests/unfinished-narrowing.integration.test.ts), and on a real PDS
in [`card-move.check.ts`](../src/wiring/card-move.check.ts). One case stays open there: when a card is opened to
everyone, a change another app makes to the private copy in the one trip between the last look and its deletion is lost,
as a space takes no swap. To count
cards stored twice, without printing content or changing anything, run `bun run duplicates:count <did>` or
`bun run duplicates:count --all` in `apps/api`.

#### Copies the audiences are owed

A save writes the member's page first and the audiences' copies after it, in other spaces, so it can end between the
two. `app.page_unpublished` therefore says that a publication is owed from before the first of these writes until one
publication has finished (`modules/page/copies.ts`). If it cannot be recorded, nothing is saved. The same row stands for
the pictures the change leaves behind in the repo (next section), so it goes only once these are gone too. A row that
needs a permission the sign-in does not have waits for the next sign-in (`since` is `infinity`) and is not tried before.

For example, a member changes the words of a card for friends, and the API is stopped before it reaches the friends'
space. The member's own page has the new words and their friends still see the old ones. The page job finds the row
within about a minute and publishes the page as it stands now. The member does nothing.

#### Pictures of a moved card

When another app deletes the page record, the cards of a page that was closed are still in the personal space and its
audiences' spaces. Until a page record names its level they are the owner's alone: nobody else is shown one, a "Preview
as" shows none, the audiences' copies are taken back, and none is moved to the repo. Without a record nobody else sees
the page at all; a new record with no level is a public page with only the cards in the repo.

A member's first save can leave a page with no level too. Its level is written out as public just before its first
card moves to the personal space, so that card reaches the people it is for. This is not done while the space already
holds cards, as they can be a closed page's: those wait, visible to their owner, until the owner chooses a level. Home
asks a member whose page names none to do so.

A card's pictures go with it: each library image record it names gets a record of the same file in the new store,
written in the same commit as the card, and the card names that one. The
record keeps its key unless another picture has it there. What becomes public never carries metadata, which can say where
a photo was taken: a private picture that has any gets a public record of the cleaned file, and the private one stays as
it was. A server that stores anything else than what it was sent refuses the move. A card its pictures' new addresses
would break, such as a text too long by them, is not moved.

A picture no public card shows any more leaves the repo, whether its card moved, was deleted or was edited; a text card
lists only the pictures its words show. One place does that, `loose-pictures.ts`, before the audiences' copies are
published, and only after the change was recorded in `app.page_unpublished`:

1. It lists the pictures and cards of the repo. A picture counts as shown when a card
   shows it at the version (CID) it has: an address in a text's words, code or links does not, nor does one the text no
   longer shows. `/images` goes by the same rule: nobody but the owner gets a picture from a text card that lists it
   without showing it. A card of a kind this version does not know, or a broken one, shows a picture whose address and
   version it names; one that has only the picture's key may mean it, so the picture stays too, and counts as one that
   stays public (below). An address that names another account in full is not the member's picture. A list that does not say
   clearly that it ended, or a card that cannot be read, deletes nothing.
2. It copies each picture the space does not have, as the stored file with its metadata, so that it keeps its CID. A
   file that comes back with another CID is not used. (Everyone else is given a picture without its metadata.) A record
   there whose file is missing is sent the file again.
3. It reads the space again, and gives private cards the copy's address where that differs: in a text only where it shows
   the picture, and never when that would break the card. Each commit is made from a
   fresh read, so it carries nothing another app has changed since.
4. It deletes from the repo each picture whose record and file it could read back from the space, if the repo has not
   changed since step 1.

A picture whose copy cannot be proven, or that such a card may mean, stays public. The answer to the change and the owner's own read of their cards
say so (`picturesPublic`), for as long as something is owed and the repo has a picture none of its cards is known to show. That is logged as `page.pictures_public` with a count and a reason,
and stays owed: the page job tries again (`later`), or the next sign-in does when this one may not write to the space
(`permission`). A try begins with a picture whatever the time, then goes on for five seconds. The space and the repo
share no commit, so another app can still delete the copy after it was read back.

A picture another app wrote may be larger than 1,500,000 bytes, or no WebP. unset cannot keep a copy of those, so it
never deletes the public one: the card closes, and the picture stays. A record that says its file is larger breaks the
lexicon and tells it so; of the others the file tells it when it is read whole and is the one the record's CID names,
and `app.page_unpublished.unfit` keeps those files' CIDs. The same answers say that apart (`picturesStay`, logged with
the reason `stays`), and the member is told that it stays, why, and where to delete it: in Your pictures when they list
it (`listed`), as they do unless the record itself breaks the lexicon, else with that app (`unlisted`), or some each way
(`both`). Each later try reads such a file again. The verdict is the last thing we really saw, and the next good read
ends it: the picture then leaves, and the notice with it. While the last try could not read the file (`unread`), the
member is told that unset keeps trying (`picturesRetried`), before how to delete it. A file that could not be read is
none of these: its card keeps `moving` and is tried again. So it is when the server answers a failure of any length, an
address elsewhere, bytes the record's CID does not name, such as a page that stands before it, or anything longer than a
picture. A record in the lexicon says that its file is no longer than that, so a longer answer is the server's trouble.
A file that really is much larger than its record says cannot be told from that, as it is not read to its end: its card
keeps `moving` for as long as the file is there. Nothing then calls the card or the picture private while the public
ones are there. A PDS refuses such a size in the first record of a file, so an app has to write it on purpose.

Unset never changes or deletes a record of another app outside its cards, and does not look for one that uses the
picture: Unset's own picture record leaves the repo all the same. A record that names the file itself keeps it: the PDS
serves a file to anyone for as long as any record in the repo refers to it, so that picture can still be read there. A
record that only points at the address of Unset's picture record stays as it is too, but what it points at is gone, and
the file with it unless another public record names it (both on a real PDS in `card-move.check.ts`).

A picture can come back the same way, as an editor's Undo sends the card as it was. A save that names a picture of the
member's own its card does not list takes it from the store the card is in, or copies it there from the other one, in
the card's commit (`own-pictures.ts`), only at the version (CID) the editor had: another picture can have its address by
now. A text holds addresses only, so its entry names the versions in `pictures`. The picture gets the key it had again,
so the address in the text still means it. It is described by the words and shown whole. A picture that is someone
else's, gone, being deleted, or not known to be that version is refused (`image_address`, `image_new`).

A card names each picture by address and version (CID), and another app can replace the record at that address. A private
picture is copied into the repo only as the version the card names. If it was replaced, nothing is published: a member
who opened the card gets `conflict`, and a card that was to follow its opened page waits for the member, shown to nobody
else. A public picture that was replaced moves to the space as it is, since everyone could see it already and it must not
keep a card from being closed. The audiences' spaces get no picture copies: their cards name the private record, which is
served only at the version named.

Unset serves a picture only to its owner, or with a card that shows it and that the caller is shown (`modules/image`),
wherever the picture is kept. One left in the repo by a failed delete, or by a record no page lists, is not served to
anyone else. This costs one read of the owner's page per picture.

### The pictures page

`pictures.ts` lists every library image in the member's repo and personal space, read from the PDS each time, with the
cards that use it. A picture is one file (its blob CID); the same file may have a record in each store, because a
private picture is copied into the repo when a public card uses it. A new picture starts in the space, so it is
private until a card uses it. Deleting one removes it from every card first, then deletes its records. The lexicon
already says a reader shows nothing for a reference to a deleted image, so this only keeps the cards tidy. A markdown
card loses the picture's `![...](at://...)` from its text too, exactly where the parser sees that picture start and end,
and no other byte (`document.ts` `withoutMarkdownImages`). A text that shows it in a way that cannot be cut out alone, or has over a thousand places where a picture may start, is
left as it is, and so is the picture (`card_kept`).

A picture is called private (`private`) only when that was found out: no public picture record, card or profile of the
member names its file, in any field and also where the record breaks the lexicon, and all of them could be read. So a
picture that is the avatar too is not, though its library record is in the space alone. Without the word the pictures
page says nothing of it. Two copies are not looked for: one that another app names in a record of its own type, and one
on a community's tab, which is in the community's space.

The deletion is recorded in `app.page_narrowing` before the PDS is asked, as a card's is (`picture-deletion.ts`). The
row's key is the picture's file; it holds the keys of the library records with that file, which the caller sends
(`records`) because the PDS that knows them may be away. `withoutPicturesIn` takes those records out of each card before
anyone else is shown it, from every store, and the picture's own route follows the cards. How it ends:

| What happened                                                 | The row    | What happens next                                                 |
| ------------------------------------------------------------- | ---------- | ----------------------------------------------------------------- |
| Deleted                                                       | `finished` | Nothing; older versions of the cards stay without it              |
| The PDS was away, the sign-in had ended, or a card changed    | `moving`   | The page job deletes it                                           |
| The answer said nothing                                       | `moving`   | The job deletes it if it is there, once; then the member is asked |
| Refused, or a card's text names it in a form not removed here | `conflict` | The member deletes it again or shows it again                     |

`DELETE /me/pictures/:file` answers 202 with `again` while the page job goes on, `GET /me/pictures` marks the picture
`deleting`, and `POST /me/pictures/:file/keep` shows it again. A card moved meanwhile gets new records for its pictures;
their keys join the row before they are written (`card-visibility.ts` `noteCopies`).

A finished row keeps each key with the public repo's revision from just before the deletion (`key@rev`). The index can
still hold cards from then or earlier, which are shown without the picture. A later card with the same key means another
picture, and shows it. If another app put a picture under the key before the deletion was over, the row also keeps the
CID of that record (`key@rev@cid`): the index does not say how far it is in a repo, so a card from then or earlier shows
the picture only when it names that version. The CIDs of the deleted records are kept too (`key@rev@cid@cid,cid`): in a space
nobody sees a card being written, and its revisions say nothing of the repo's. A card there is shown without the picture
when it names one of those versions, whenever it is from, and also when the spaces were put back to an earlier state.
Another version under the key is another picture. If no store told which version was deleted, only the one put there
since is. `publishPage` leaves a picture that is still being deleted out of the audiences' copies, by the
same rule as a read (`withoutGone`). The avatar's file is given only if no deletion began, and the account still stands,
by the time it was read (`modules/image` `memberAvatar`).

A deleted picture is nobody's avatar either (`narrowing.ts` `isAvatarGone`): not on a page or in people search, and its file
is not given. That is so until the profile was seen being written after the deletion, which is how the member chooses the
same picture again.

### Cards a page left out

A card the page lists that is missing, or that cannot be made out, is not shown. `GET /users/:actor/profile` tells only
the page's owner how many (`leftOut`), and web says so on their own page. Anyone else gets the answer they would get
without those cards.

## Pictures and uploads

A new picture becomes a draft: the image worker (`apps/image-worker`) turns it into the WebP a library image holds,
and the draft keeps that file for a day, owned by the member, until a save publishes it to their PDS
(`sh.unset.embed.image`) or it expires. Nothing reaches the PDS at upload time: a blob no record uses is never removed
by the PDS, so an abandoned upload stays on our side. A member sends at most 50 pictures a UTC day
([Limits](libs.md#limits)), counted before the worker has them: one it refuses or fails on counts too, and one it had no
place for does not.

Right before a draft is kept, the session that sent the picture is read again (`StillSignedIn`): a member who signed
out everywhere or deleted their account while it was converted gets `no_session`, and no draft is left behind.

The device strips a picture's metadata before sending it (`@unset-sh/picture-metadata`). The same strip runs again in
memory, so neither the check nor the worker sees a file that still carries it, and only the converted WebP is kept. A
file that cannot be stripped is refused with the code the device would have given.

A picture is up to 30 MB and stays in memory until it is converted, so one API process limits them twice
(`shared/http/upload-places.ts`). It holds six at most, still arriving or whole, and checks and converts two at a time.
Room for it is made as it arrives, up to the length it declares, and freed as soon as the picture is answered, not at the
next garbage collection.
A member has one picture under way at a time. That, their session and a new member's allowance for the day are asked
before any of the picture is read; an upload that never became a picture gives its allowance back. A slow picture
therefore holds memory and keeps nobody from being converted. A picture taken from the member's own library is small, so
it needs no place in memory, but it takes the member's one place and a place to be converted like any other. An upload waits up to 4 seconds for each of its two
places and then gets `busy`. A picture has 20 seconds to arrive; past them the read ends with `invalid_request`. Both
places are given back once the request is over, however it ended, and a caller who leaves is out of both lines at once.

Two other bodies may be over 32 KiB: a large edit of the search sources (`PATCH /me/preferences`, 2.5 MiB) and the chat
door's key copy (`POST /chat-door/space-copies`, 7 MiB). Who sends them is known only once they are read, so the gate in
`serve.ts` holds six at most of each, from the first byte to the answer. The next waits up to 4 seconds and then gets
`busy`. One of up to 32 KiB waits for nobody.

Link previews have places of their own (`createPreviewPlaces` in `modules/page/link-previews`), as a page and its picture
stay in memory until they are answered. One API process reads four at once, and a member has one at a time. A preview
waits up to 2 seconds for a place and then gets `busy`, as does a member's second. A member who leaves ends the read. The
page and its picture have 8 seconds together; without the picture in time the words are answered alone. Of a tag's text
only the beginning is read, as much as a card can hold.

Every picture passes a check (`PictureCheck`: our Ozone's labels, `libs/ozone`) before the worker sees it. The
check fails closed: no check mounted means no uploads, and a check that throws or cannot answer refuses. Without Ozone
configured, the only check is `skipCheckForTestAccounts`, mounted only on the closed list of web origins whose
accounts are all test accounts; that list does not grow by configuration.

A picture read back from a PDS passes the same check before anyone but its owner is given it, whether it is in the repo
or in the personal space, since another client can put one in either (`modules/image/served.ts`). The owner always
gets their own private pictures, to see, move or remove them, unless the known-abuse screen below refuses one. Ozone cannot label a record in a space, so for those the
labels that count are the account's and those of a public copy under the same key.

An avatar's file is read from its own server, so the known-abuse screen below sees it before anyone does
(`modules/image/found-pictures.ts`), members' and communities' alike. The image worker converts it for its hashes. A PNG or
JPEG is shown as the WebP the worker made, kept in the API's memory, 32 MiB in all (`libs/image-worker/kept.ts`). A WebP
is checked and shown as the other app encoded it, without its metadata and its colour profile: only what is uploaded
here is always converted. Converting a found one takes the worker about 0.4 seconds, one at a time, and that memory
holds some 70 of them, so a page of twelve would wait about five seconds after each restart. One the worker cannot read, an animated one included, is not shown. The
worker hashes a WebP once: when it was cleared its hashes are kept in Postgres ([below](#the-known-abuse-screen)), from
the upload for one uploaded here, so few reads need the worker. Avatars that do are converted one at a time: at most 16 are under way in an
API process, each account has one of them, and one waits at most 5 seconds. The turn goes to the account that used the
least of the worker's time lately, half of it forgotten every 10 minutes, and a full line sends away the one that used
the most (`libs/image-worker/worker-line.ts`). So accounts that keep the worker busy wait behind the others, on
whatever servers they are. Accounts that are not settled share the turns as one: those that joined unset less than seven
days ago or never, those a report or a moderator holds, and communities. Settled members have the other half, and either
side uses what the other leaves free. So many new accounts slow each other's pictures down, honest new members' among
them, and hardly the settled members'. The worker's two places are for uploads
alone. It converts an avatar only while no upload is there, and stops it for the first that comes
(apps/image-worker/docs/design.md). Without a turn the read answers 503 and the page shows the generated avatar; nothing
keeps that answer, so the next view asks again. A file the worker failed on is left alone for a minute. Every read still
asks for the profile, the file and the check, so a removed or blocked avatar is gone at once. A file the worker refused,
an animated one for example, is given to it again after an hour.

An avatar that matches the list is answered as no avatar, so the generated one shows, and unset reports the account to
its Ozone as it does for an upload, once for each account and file. No evidence package is sealed: nobody sent the
picture to unset, and the address unset has is the reader's, which is never recorded for this. Where every
account is a test account and there is no list, nothing can match, and a WebP is shown without the worker.

A picture on a card is screened in the same way before it is served, by the same code and verdicts
(`modules/image/page-pictures.ts`): from a member's repo, from their personal space and from a community's tab, for
everyone, its owner included. One uploaded here was screened then. One that was not
screened yet takes its turn in the avatars' line. Without a turn it is answered 503 and its tile shows the
placeholder, and the job `picture-screen` screens it, so a later view has it. The job reads the picture again from where
it was, a tab as the reader who asked. An API process reads up to four at once, but one for each member and one from each
server, a tab's as its reader's, so a server that does not answer holds up only its own; the others wait their turn, for
about an hour at most. The worker still takes one at a time, only while no upload is there. A picture is tried eight
times in about two minutes; then the next view asks again. It makes at most 300 tries an hour for one account and 3,000
in all, those a server did not answer included; one the worker had no turn for is not counted. Until it was screened a
picture stays unshown, whatever ended its try.
A match is answered as no picture and reported once, as an avatar's is, also without an evidence package. For a picture
on a community's tab the group host is asked whether the reader may have it before the file is read, and again after the
label check and the screen, so someone who lost their role meanwhile is not given it. A save, a move
and closing a card read the file without this screen, so a picture that waits, or was refused, never keeps a card open.

### The known-abuse screen

The last step before a draft is kept is the screen (`modules/image/safety.ts`), so drafts, private pictures and public
ones are all covered. The worker answers the PDQ hashes of the very WebP it wrote, and the API matches them in memory
against the held list (`PICTURE_HASH_LIST`, one hash per line with its list's name): at most 31 bits apart is a match.
A picture without transparency has one hash. One with transparency has four, of its stored colours, on white, on
black and on middle grey, and any of them can match, so it is judged as people see it on a light page, on a dark one and
on a colour between them. A faint picture is judged
by the quality it has with its contrast stretched. A hash of quality under 50 after that matches nothing: the picture is
close to one plain colour or a plain slope. No picture or hash leaves unset for this check. The API
does not start without a hash in the list, except where every account is a test account: on this machine, on `.test`
hosts, and with `PICTURE_CHECK=skip`. A picture reused from
the library is screened the same way, and the stored file is kept as it is. The worker takes in no WebP only to hash it:
one that is reused, or read back from its server, is converted once more, and its hashes are those of that version.

The hashes of each WebP the screen cleared are kept in `app.picture_hash` (`libs/postgres/picture-hashes.ts`), so that
no file is hashed twice, whoever has it. For a picture uploaded here that is when a save puts it in a record; until then
they are in Valkey with the draft and go with it after a day, so a picture that was only a draft leaves no row. The save
reads them together with the draft, so a cache that goes away meanwhile loses none; a process that ends right after the
save may, and the picture is hashed when it is first read. A row is read as strictly as the worker's own answer, one
hash or four, with a quality each; one that is anything else is deleted and the picture is hashed again. They are what
the worker answered, not a verdict: the verdict on an account's file is only a copy in Valkey, for 30 days and for one
list. When that is gone, or the list is a new one, the API asks the list of the kept hashes, without the worker. So a
new list is asked of every picture before it is next shown, and those it does not have show without a gap. A picture
nobody looks at is not asked about, as the table does not say whose it is. A row goes a year after its picture was last
looked at; the picture is then screened as a new one. When the worker's hashing changes, a migration must empty the
table. `SCREEN_VERSION` (`libs/valkey/image-drafts.ts`) goes up then, and also when the hashes are read or matched in
another way, so that no verdict given before counts.

On a match nothing is kept or published, and the member sees `refused`, the same answer as any other refusal. The API
seals an evidence package (`modules/image/evidence.ts`): the picture, the DID and the handle, the upload time, the
address and the browser and system name that web passed on with the upload, and the match. It holds nothing else:
nothing is collected after a match that unset did not already have. The package is sealed to `EVIDENCE_PUBLIC_KEY`
with a `b1` box (`packages/seal`), whose private key Alex keeps offline, and a plaintext manifest holds the SHA-256 of
each item and of the sealed text, and the time it was sealed. Unset reports the account to its Ozone in its own name
as child safety (CSAM), marked automated, with no picture or hash in the report; without Ozone and unset's service
identity nothing is filed. A log line says only whether the package was kept and the report filed.

A report that Ozone did not take, or whose answer was lost, is not dropped. The package keeps the account beside it
(`unreported`), sealed under the API's own keys because the API cannot open the package. The job `evidence-reports`
(`wiring/evidence-reports.ts`) looks every minute and sends what is due: 5 minutes after the match, then after twice as
long each time, at most every 6 hours, until Ozone takes it. The account beside the package is then removed. A report sent
again carries `sentAgain` in `modTool.meta`, since Ozone may have stored the first and only its answer was lost; two are
better than none. It ends otherwise only with the package. While one waits for over an hour, the hourly evidence sweep
warns with `evidence.unreported`, for the last time in the pass that destroys the package, and `evidenceUnreportedS` in
`/health` is a sign for a person ([staging](../../../deploy/environments/staging/README.md)). When the package could not be
kept either, nothing sends the report again: the log line `evidence_lost`, `not_flagged` is all there is. Packages from
before 23 December 2026 have no such mark.

What the text checks report is sent once, and a report that Ozone did not take is logged as `text_check.unfiled`. A
visitor's report is sent once too: the visitor is told that it did not arrive and can send it again.

Packages live in schema `evidence`, apart from member data and outside account erasure. `backend` may only insert
one, run the retention sweep, and read and clear the account still to be reported; no grant or function lets it read a
package. The hourly sweep destroys a package 21 days (504 hours) after the notification unless a hold runs longer. One
that someone reads or changes at that moment waits for the next sweep.

Whoever answers a police request gets a database login of their own, made by hand as the superuser. The limits end a
transaction left open, which would keep the sweep from the package it read:

```sql
CREATE ROLE <name> LOGIN;
ALTER ROLE <name> SET idle_in_transaction_session_timeout = '1min';
ALTER ROLE <name> SET transaction_timeout = '5min';
ALTER ROLE <name> SET idle_session_timeout = '15min';
GRANT CONNECT ON DATABASE unset TO <name>;
GRANT evidence_reader TO <name>;
\password <name>
```

They read a package in two steps:

1. `SELECT evidence.ask('<package id>', '<reason>');` writes a line in `evidence.access` and answers its number.
2. `SELECT * FROM evidence.read(<number>);` gives the package, only once that line is committed, only to the login that
   wrote it, and only within 10 minutes. In one transaction with the first step it is refused, so a rollback leaves
   nothing read. Each read in those 10 minutes counts under the same line.

Three more functions change a package. Each answers whether it did, and writes its line together with the change:

- `evidence.mark_notified('<package id>', '<reason>')`: the police were told today. Once only.
- `evidence.hold('<package id>', '<until>', '<reason>')`: a court order's date. It must be still to come and later than
  the one that stands, so a hold is only made longer: check the date, as none of these functions ends a hold early. A
  package past its time is not held again. A date more than 5 years away is refused until
  `beyond_five_years => true` follows the reason.
- `evidence.dismiss('<package id>', '<reason>')`: destroys a package never notified, unless a hold stands.

A line that ends in `_attempt` (`hold_attempt`) changed nothing. Lines from before 2026-12-23 do not make that difference.
An `open` line says that someone asked, not that there was a package to read. The name in every line is the login, never one the reader
gives. The log does not bind the owner of the schema (`migrator`) or a superuser: they can read the tables without a
line, and change or remove lines. What they read is still sealed to the key Alex keeps offline.

Card pictures read back from a PDS or a community's space pass this screen too, whichever app put them there
([above](#pictures-and-uploads)). Search results' thumbnails do not, and no label check sees them.

Without a list and key, only test origins take uploads, screened against an empty list. Staging's list holds only the
hash of `deploy/environments/staging/screen-test-picture.png`, and its key is a placeholder whose private half no one
holds.

## Text safety

Every card a save writes, on a member's page, in their personal space or on a community tab, passes the automatic text
checks (`shared/text-safety`) on unset's own servers; no words are sent anywhere else. The checks read every string a
record holds except types, links to records and blobs, CIDs and dates, and the web addresses in it, alone or inside
words, with or without `http(s)://`, and with any number of slashes after the scheme, as browsers read them. A string
counts as only an address, or as a record link, when all of it is one; otherwise its words are read too.

The other texts a member shows to others pass the same checks through `saveScreened` (`screen.ts`): the profile's name
and description, the search title and description, a new community's name and description, a community's join form,
and the answers sent with a request to join. `app-tests/text-checks.test.ts` lists every route that takes free text, and
fails on one that is neither checked nor listed with who reads its text.

Only what a member sends is checked, when they send it. What was saved before stays as it is and stays readable: it
is not checked again until its member changes that text, and a card changes place or audience without a new check.

- **Known-abuse addresses** (`lists.ts`): an address that matches the list exactly, whatever its scheme (or none), host
  case, trailing dots on the host, leading `www.` or fragment, keeps the card from being written. The save refuses it
  as `content_refused` with no field, so the member is not told why, and unset reports the author's account to its moderators. A list may give an
  address as the SHA-256 of its key (host, path and query), so the file need not hold the address itself.
- **Known-abuse terms and the classifier**: a term matches as a whole word after terms and text are folded alike:
  width (NFKC), invisible characters (default-ignorable code points, read both as nothing and as a word break),
  accents (U+0300 to U+036F; other scripts' marks stay), Cyrillic and Greek letters that look like Latin ones and Latin
  letters with a stroke (`confusables.ts`, from Unicode's confusables.txt) and case. Folding is one-way, so a Cyrillic
  or Greek term made only of look-alikes, such as `сор`, folds to Latin (`cop`) and also matches the Latin word, in
  either case. Stripping that accent block also folds Cyrillic `й` and `ё` and Vietnamese tone marks.
  Tracking parameters are not removed from addresses: address matching is exact by design. Once a card is saved, a
  listed term or a classifier label scored at or above the threshold sends it to review in Ozone as unset itself,
  through the automatic reports of
  `shared/reports` (marked automated). A list hit reports as child sexual abuse material, a child-safety label as
  child safety, anything else as other. Nothing is removed automatically; moderators decide. A record in a repo is reported by its strong ref. Ozone cannot name a space record, so one in a space is
  reported by its author's account and where it is, without its words.
- The checks after a save run in the background, so a classifier that is down never holds a save; it is logged
  (`text_check.unavailable`), as is a flag that could not be filed (`text_check.unfiled`).

The lists come from the file `TEXT_SAFETY_LISTS` names (`libs/text-lists`), reread every 10 minutes; a file that
does not load refuses the start, and a later bad copy keeps the lists already loaded. Its shape is
`{ "source": "...", "urls": [], "urlSha256": [], "terms": [] }`; `libs/text-lists/test-list.json` is a synthetic
test list. The vetted lists come from the Canadian Centre for Child Protection. The classifier is a
sequence-classification model served by Text Embeddings Inference inside the stack (`libs/text-classifier`,
`TEXT_CLASSIFIER_URL`); the labels that flag (`TEXT_CLASSIFIER_LABELS`) and the child-safety ones are configuration, since they depend on the model.

## Plugins

A plugin is a package of one name and exact version, its UI and backend stored by hash, that Core runs for one
member's installation of it. Core keeps what each run stands for (`Run`): who the plugin acts for, the operations
granted when the run began, its call budget and its deadline. The API process that started a run holds it, and answers
the calls that arrive on that run's WebSocket (`libs/plugin-sandbox`). The runner and the plugin are given no token or
session.

The plugin reaches Core only through its run, which answers an operation only while the run lasts and was granted it, after
two more checks: the installation record (the authority) is enabled and holds the operation, and the member may do it on
the resource. A write that waited its turn is checked again right before it is
made, in the turn a removal's delete also takes; a notice is checked again right before it is delivered. A member with an erasure on record (`app.erasure_pending`) has no
installation to these checks, so runs stop calling Core as soon as it begins. A run holds one of the member's places as
a lease of its own on Valkey, which expires with the longest run. Installing is one write, the record, which is in force at once. Installs and removals of one plugin for
one member run one at a time, so that a removal never deletes what another tab has just installed. They take turns by a lease of a minute at most, which holds no connection while the
member's data server answers ([decision 0026](../../../docs/decisions/0026-long-work-holds-a-lease.md)). A removal switches the plugin off before it waits for its turn.
Removing switches the plugin off in the
record, deletes the plugin's stored values, then the record; a step that fails leaves the plugin
installed but off, and removing again finishes the job.

## Following, friends and blocks

- When a member ends a friendship, takes back a request or an approval, or removes someone, that person comes off the
  member's list, whatever their own records say. Their ids and dates decide nothing about it.
- Only a newer record of the member's own is left standing, for example a friendship made again in another app. The person
  is off the list all the same, the answer says `waiting`, and visits try again until the member chooses.
- Someone who is blocked gets the answers they would get if they had only been taken off the followers. The member's
  setting for friend requests and a server that is away count for them as for anyone else.

How it is recorded is in [libs.md](libs.md#what-a-member-ended), and what the records mean in
[friendship.md](../../../docs/protocol/friendship.md).

## Chat accounts and the door

A member's Matrix user is an opaque random localpart, never derived from the DID or handle, so a Synapse key query
cannot confirm who has chat. The API keeps the DID to localpart mapping. Where chat is configured, the row is drawn
right after the unset.sh account (`createChatAccountMaker` `draw`, from Better Auth's account hook) and the API then
makes the Matrix user with a server sign-in (`apps/chat-server-policy` `ticket_login.py`), so others can send a message
request before the member opens chat. A member from before that gets the row from the sweep or their first chat
ticket. Lock, unlock and erase follow the unset.sh account: a locked or deleted account gets no ticket, so no new
sign-in, and its devices are ended through the homeserver's client API.

The chat door on unset.cc has no unset.sh session, so it asks the API with an envelope signed by its own key (kid
`door`, audience `api`, `libs/chat-server`). The envelope names the viewer, the member its browser signed in as,
the reference of the unset.sh session that signed it in (the ticket's `sessionRef`), and what it asks about. Once the
envelope verifies, its `jti` is accepted once, and that reference is one of the viewer's live unset.sh sessions, the API
answers as it would answer that viewer: the same profile read and the same 404. A door that is not trusted can ask only
as members signed in through it, and only while that unset.sh session lasts. Commands:

- `end_device` ends one chat device of the member when their browser logs out; the module answers it without the
  live-session check (`modules/chat/service.ts`).
- `passkeys` says whether the member has an unset.cc chat passkey at the door (`has`), which decides the ticket's gate.
- `setup` reports where the member's chat setup stands (`state`: `key_saved` or `needs_attention`), for unset.sh's
  reminders.
- `block` and `report` name a chat partner by `localpart`, as the member would from their profile.
- `space_copy` reads or writes the member's encrypted key copy in their own space (`op`: status, save or read).
- `delete_media` deletes one file the member sent (`mediaId`) after their page deleted its message.
- `verify_passkey` asks whether an assertion made on unset.cc is of one of the member's unset.sh passkeys and answers
  `challenge` (base64url of 32 bytes), so chat unlocks with the member's one passkey.

## New member limits

A new account earns trust (`src/shared/trust.ts`). For seven days after a member first signed in to unset.sh
(their Better Auth user's creation) they are limited: 20 follows, 10 friend requests and 20 picture uploads a UTC day,
no new conversation with someone who neither follows them nor is their friend, and no founding a community. Unset's own
accounts may still found one. The rules live in the API, so web, chat and a future mobile app refuse the same things:

| Action                         | Route                                      | Refusal                 |
| ------------------------------ | ------------------------------------------ | ----------------------- |
| Follow, ask to be friends      | `PUT /users/:actor/:kind`                  | 429 `new_member_limit`  |
| Upload a picture               | `POST /me/images`                          | 429 `new_member_limit`  |
| Found a community              | `POST /communities`                        | 403 `new_member_limit`  |
| Start a conversation           | `POST /chat-door/contacts` (the door asks) | 403 `new_member_limit`  |
| Any of these, standing unknown | the same routes                            | 503 `trust_unavailable` |

The limits lift early once two of four ways are met: a passkey or a proven authenticator app; real public history
elsewhere on the network (an account at least 90 days old with 10 posts and 10 followers, read from Bluesky's public
AppView by DID, never from the member's PDS); a friend who joined unset at least seven days ago and is not limited; and a
published page with a name, a description and a card. A friend counts once both of them accepted, each by the record in
their own space, as chat asks it (`areFriends`): the member's own friends list only says whom to ask, at most five of
the first twenty it names. A review looks at the ways again: `GET /me/trust` always, a gated action when the last review is
over ten minutes old.

A change of standing names the states it may come from and is one statement, so a review that began before a report or a
moderator's decision writes nothing over it. A report holds a member who was limited when it came, even when their
limits lift at that moment.

Only the resulting standing is stored (`app.member_trust`): `limited`, `held`, `restricted` or `lifted`, when the
seven days end and when the ways were last looked at. The ways themselves are never stored. Today's use of each
allowance is a counter in Valkey that expires after two days (`libs/valkey/daily-counts.ts`); with no queue Valkey, which
only dev and test may leave out, one API process counts alone. When Valkey does not answer, the action is refused
([Valkey](libs.md#valkey-libsvalkey)). An action that was charged and then fails is given its
charge back, to the day it was made on: a follow or friend request that failed, and an upload when the image
worker is busy or down or the day's 50 pictures are used. A picture the check refused stays charged. An action that was not
charged, because the limits had lifted by then, gives nothing back.

A report sent through unset (`POST /reports`, a chat report) holds a limited member: the seven days no longer lift the
limits and the page way stops counting, but the other three ways still do, so one report alone cannot keep someone
limited for good. `GET /me/trust` says nothing of it until the seven days are over, since the moment of a report would tell
the member who sent it: until then it answers as for any new member, the page way included. A report about an established member changes nothing here. A moderator's `restrict` puts any member
back under the limits until a moderator's `release` (moderation, handoff item 9). A member who is limited because they
are new or reported carries `newMember` on their chat name (`POST /chat-door/names`); a moderator's restriction does not
show. Their profile and their requests say nothing of it.

Erasure deletes the row. A member who signs in again after erasing is a new Better Auth user, so new again.

## A sign-in that did not finish in this browser

A new session is taken only in the browser that started the sign-in, known by its nonce ([libs.md](libs.md), "Sign-in
lock"), and within an hour. Four times that signs out somebody who did nothing wrong; each costs one new sign-in, mixes
up no accounts, and the page says that the sign-in did not finish in this browser. The connection broke off after the
callback, and they came back more than an hour later. A sign-in page asked for before the browser had a nonce answers
after the callback and replaces it, or they signed in twice from two such pages, also as the same member. Or an API from
before sessions named their browser made the session during an update. The nonce's cookie lives a day; when that ends in
the middle of a sign-in, it costs the same.

One more late answer costs a sign-in: a page that finds its session over removes the cookie, and when it lands after the
browser has signed in anew, it removes the new one's. Nobody is mixed up; the session left over ends by itself within
seven days.

## Account erasure

Deleting a member's unset.sh account removes everything unset.sh keeps about them, but for their DID in a list people
search leaves out until they sign in again, and its access to their AT Protocol account ends. Their AT Protocol account
stays on their sign-in server. Its records, the private space on their PDS included, stay there too unless the member
asks for `DELETE /me/account?records=delete`: then what unset.sh wrote on their PDS is deleted first, while the
grant still allows it, and if that does not finish nothing on unset.sh is deleted. The answer says whether trying again
can help: `records_failed`, or `records_refused` when the PDS does not let this sign-in delete something that a new
sign-in may. The account can always be deleted without its records. `account.records_failed` logs why a try did not finish
(`time_up` after a minute, `unclear_end` for a server whose lists do not say that they ended, or how the call failed) and
how many of the member's own spaces it had done, eight at a time.

Some records no sign-in may delete: one another app made of a type unset.sh does not write there, or one of a type
unset.sh has stopped asking for (`sh.unset.actor.preferences` and `sh.unset.notification.settings` in a private space).
Signing in again would not change that, so it holds up neither the other records nor the account. The record stays, the
answer has `recordsLeft: true` (200, or 202), the page after the deletion says that some records had to stay, and
`account.records_left` logs in how many places, without a name or an address. A place is one collection in one space or
in the public repo, or one other person's inbox. Such an inbox is found through records that are deleted with the rest, so before the first of
them goes a verification row `records-left:<userId>` says that something stays, without what or where. A later try, on
any copy of the API, then answers `recordsLeft` too, and the row goes with the account. A record that turns up after its
collection was emptied makes the try `records_failed`, and the next one deletes it. Whether a sign-in may is decided by the permissions asked for today
(`maySignInDelete`), never by the refusal alone. Records of other apps' own types in the member's own spaces are not
unset.sh's to delete, and are not counted.

The requests and notices a member left in other people's inboxes are in the member's own repo. Their own PDS deletes
them, one `com.atproto.space.clearRecords` for each inbox, so nobody else's server can hold a deletion up. That needs only
the `delete` a sign-in asks for. A sign-in cannot list whose inboxes the member wrote to (`read_self`), so they are found
through the member's own graph records and lists. A notice to someone none of these name any more, such as after an ended
follow, is found by the delivery record kept for it; one left before unset kept these stays in the member's repo.

A PDS clears an inbox whole or not at all. When the member's repo also has a record of another app there, the request and
the notices with a delivery record are deleted one by one, and the inbox counts as a place that kept something.

Each collection is emptied from its first page until nothing is listed, so no way of paging hides a record and those
written meanwhile go too. A server that still lists what it deleted fails the try. One try takes at most 60 seconds and
the next has less to do. The inboxes of the people on the member's lists count as cleared for an hour, in the API
process's memory, so a try goes on with those that are left.

A member who has a way to confirm must use it to delete. One who can no longer use it asks instead
(`POST /me/account/deletion-request`, from a session signed in within ten minutes). The request is one verification row,
`account-delete-request:<userId>`, holding when it was made and an id of its own. It can be used by `DELETE /me/account` from a session
signed in within ten minutes once `DELETE_WAIT_S` (72 hours) has passed and for `DELETE_WINDOW_S` (seven days) after,
and stays until the erasure begins, so a deletion that never began can be tried again. The start uses it up in the
transaction that records the erasure (`app.take_deletion_request`), so a cancelled request begins nothing, even when the
lease below was lost, and a cancel after the start answers `deletion_begun`.

Who finishes a deletion depends on how far it came. Once unset.sh has begun to erase what it keeps itself
(`app.erasure_pending` has the row), nothing stops it and unset.sh finishes it without the member. Before that only the
member can: their records are deleted with their own sign-in, and only they can say whether those should still go. The
account page and the page after a deletion say on which side the member is.

With `records=delete` the first step that cannot be undone comes before that point, on the member's own server. So
right before the first delete is asked for there, every deletion records that it has begun, and with it that the records
are to go (`DeletionClaim.commit`): in the row of the request it uses, or in the same row made for it when the member
confirmed. One statement does it, which a cancel's delete either precedes or finds done. A server that could not be
reached, or had nothing to delete, leaves things as they were: a request can be cancelled and lapses.

That a deletion has begun does not lapse and cannot be cancelled (`deletion_begun`). When the records do not all go, or
the process stops, the account stays usable and `GET /me/account/deletion-request` answers `begun` until the member
goes on. The next `DELETE /me/account` deletes the records too, unless it says `records=keep`: then those that are left
stay in the member's repo.

Restoring a backup keeps that a deletion had begun, and that records stayed, while every request, code and confirmation
goes. Such a deletion then takes a confirmation to go on, or a new request, whatever it began with.

The record of a beginning permits nothing by itself. Going on takes what every deletion takes: a confirmation, or a new
request with its wait, which can be cancelled while the deletion stays begun. One that began with a request, by a member
who could not confirm, also goes on after a fresh sign-in alone, for `SIGN_IN_FINISHES_S` (30 days) and only while the
member's ways to confirm are exactly those of when it began: the row keeps a hash of the passkeys, the authenticator
with its backup codes, and the security email. `begun.signInUntil` says until when, or null. Whether that is so is
decided under the lock of the ways to confirm, and the same step writes the time of this try into the row: a change of
them comes before and is seen, or after and is too late for this try. The ways are read once more after that, for a lock
lost with its connection. The lock is not held while the member's server
deletes the records.

A caller says with `begun=yes` or `begun=no` what the member was told, and when that is not how it is nothing is deleted
(`deletion_changed`): the page then says how it is and asks again. The same answer goes to a deletion that would leave
the records and waited while another one took some of them.

Asking sends
`account_deletion_requested` to every session but the asking one, sessions signed in later included, and the asking
session cannot hide it for 24 hours; with mail configured, it also goes to their security email, once. A warning the mail server refuses or never answers for is logged (`account.deletion_mail_failed`), and the job `deletion-warning` sends it again while the request waits, for some four hours while nothing went out and once more when nobody knows. When the notice cannot
be stored the request is removed again and the call fails, so no request waits unannounced. Any session can cancel it, by its id: a page opened before a newer request leaves that one, and a notice that fails takes back only the request it was for. A cancel waits for a deletion already under way (one lease per member, `LockNamespace.deletionRequest`, held for the whole deletion, records clear and erasure included, and around the cancel; a lease that cannot be taken fails the call), so it never answers ok for a deletion it could not stop, and the security email is told again: that the account was deleted when it is gone, and that its deletion has begun when unset.sh still has to finish it. That mail is sent once only, as nothing keeps the address after the deletion. Whoever
holds the member's PDS sign-in can ask too, so the wait, the notice and the cancel are the guard.

### Ways to confirm

A member confirms with a passkey, an authenticator code, a backup code or a code sent to their security email.
`libs/auth/confirmations.ts` keeps with the confirmation which one it was, for five minutes and for that session: the
passkey, the app, the list of backup codes or the address, by when it was proven. It counts only while the member has that
very one, which is asked where the confirmation is used.
Deleting the account cannot be undone, so it takes only a confirmation made for that (`purpose: account_deletion`), where
the page said so. Such a confirmation counts for everything else too, and one made for something else stays for that.
Deleting the account and downloading its data use the confirmation up. Which rule holds, a confirmation or a sign-in
within ten minutes for a member with no way to confirm, is then decided in the same step, under the lock that each
change to the ways takes (`takeConfirmation`).

| Action                                                                                  | What it takes                                                              |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Adding or removing a passkey, the authenticator or the security email, new backup codes | a passkey, an authenticator code or a backup code, once the member has one |
| The same, for a member with a security email alone                                      | a code sent to it                                                          |
| The same, for a member with no way yet                                                  | a sign-in within the last ten minutes                                      |
| Renaming a passkey, and what only a passkey opens                                       | a passkey                                                                  |
| Deleting the account                                                                    | any of the four, made for that                                             |
| Everything else that asks for a confirmation                                            | any of the four                                                            |

A change is judged when it starts and again when it ends, under one advisory lock for each member
(`LockNamespace.confirmationMethods`), so two changes at once cannot both count as the first. A code sent to a new
address while the member had no stronger way stops working once they have one. Once a method is removed or replaced,
nothing it confirmed counts any more, in any session, also a confirmation that is only kept afterwards, by a request that
lost the lock or a process that was killed. A code for a new address keeps what asking for it was confirmed with, and
proves nothing once that is gone. Right before the change, every code still out to prove a new address ends too, and so
does what the member's other passkeys confirmed when one is removed. A passkey is checked under the same lock, and so is
the confirmation that renaming one needs. The lock can be lost with its connection while the work under it goes on, so a
change asks whether it still has it right before it is made. A member who lost their passkey and has
only the security email left cannot change their ways to confirm until recovery
([decision 0004](../../../docs/decisions/0004-recovery-proves-identity-inside-unset.md)) is built; they can sign in, use
their page and ask for deletion.

After a change, `libs/auth/factor-notices.ts` sends a `security_changed` notice and, where a security email was proven
before the change, a mail to that address: the old one when it was replaced or removed. The notice goes to every session
but the acting one, later ones included: an owner whose browsers were ended first, and who signs in again afterwards,
would never see a notice kept to older sessions. Neither names the address or the browser. A notice or mail that fails is
logged (`account.security_notice_failed`, `account.security_mail_failed`) and does not undo the change. A notice is tried
up to three times before the change is answered. **A limit:** the change and its notice are two steps, so a process that
dies between them leaves a change nobody hears of. New backup codes count as a change, since they open what a passkey
opens.

These are all the counts (`CODE_LIMITS` in `libs/auth/confirmations.ts`; `confirmations.limits.test.ts` compares them and
the words). A session that guesses uses up its own tries first, not those of the member's other browsers.

| Count                   | What is counted                                                   | For whom                                   | Most | Counted for | What the member sees then                                                                 |
| ----------------------- | ----------------------------------------------------------------- | ------------------------------------------ | ---- | ----------- | ----------------------------------------------------------------------------------------- |
| `wrongInARow`           | wrong codes with no right one between, whichever way they confirm | a session                                  | 10   | 15 minutes  | "Too many codes didn't work. Try again in 15 minutes, or tomorrow if it says this again." |
| `wrongInSession`        | wrong codes                                                       | a session                                  | 30   | 1 day       | "Too many codes didn't work. Try again in 15 minutes, or tomorrow if it says this again." |
| `wrongOfMember`         | wrong codes                                                       | the member, all their sessions             | 100  | 1 day       | "Too many codes didn't work. Try again in 15 minutes, or tomorrow if it says this again." |
| `mailedCodeTries`       | wrong tries of one code sent by email                             | the code                                   | 5    | 10 minutes  | "That code has run out. Send another code, or use the newest one."                        |
| `mailed`                | codes sent by email, for anything                                 | a session                                  | 1    | 1 minute    | "A code was just sent. Check your email, or ask for a new one in a minute."               |
| `confirmCodesOfSession` | codes sent by email to confirm with                               | a session                                  | 5    | 1 day       | "No more codes are sent until tomorrow. Use the newest one, or another way to confirm."   |
| `confirmCodesToAddress` | codes sent by email to confirm with                               | that address, whichever sessions ask       | 15   | 1 day       | "No more codes are sent until tomorrow. Use the newest one, or another way to confirm."   |
| `setupCodesToAddress`   | codes sent by email to prove a new address                        | that address, whichever members ask for it | 5    | 1 day       | "No more codes are sent until tomorrow. Use the newest one, or another way to confirm."   |
| `authenticatorCode`     | uses of one code of the authenticator app                         | the member                                 | 1    | 90 seconds  | "That code didn't work. Check it and try again."                                          |

Using a code sent by email ends its minute, so the next one can be sent at once. So does a method that goes, for the
codes that end with it. The counts for a day stay.

A passkey is not counted: it cannot be guessed. A day begins with the first one counted. Web also
limits how fast one member asks (`codes` and `security` in `apps/web/src/lib/server/http/limits/policies.ts`).

### Erasing an account

No step spans the systems, so each step is safe to repeat and an erasure that fails part-way is run again from the
start. Chat, what plugins stored and the application rows go first, then the AT Protocol grant, and the authorization
facts last. Better Auth deletes the user, accounts and passkeys
after this returns (`libs/auth/user-erasure.ts`, run from `better-auth.ts` `beforeDelete`). The rows step also
deletes other members' follow and friend notifications about the member, whatever handle they had then, and records the DID in
`app.erased_member`, with the plugins they had installed until what those may have stored late is cleaned.

`app.account_leaving` is the one place that says whose account is erased (`gone`) or being erased (`going`). A write that
names a member asks `app.hold_account` in its own statement, or `app.hold_user` when it knows the Better Auth user. Both
take the member's `LockNamespace.memberRows`, shared, until the transaction ends, and the rows step takes it alone. So a
write lands before the deletion and goes with it, or is refused. A user who deleted their account and signed up again is
another user, and `hold_user` answers `gone` for the old one. Plugin permissions, the Search and AI choices, community
grants, pages being closed and publications owed also give `hold_account` the user who asked, so a request of the old
account cannot change those of the new one. Nor can it use the new sign-in: each request and each page or graph job
carries the user it began for (`shared/identity/asker.ts`), and a call to the member's server asks whether the account is
still theirs before it restores the session and as each write leaves (`libs/atproto/pds/pds-call.ts` `sameAccount`). It
ends as signed out, with nothing sent. Work that nobody of theirs asked for, such as a change another member's action
makes in their space, names no user. While an erasure is `going` only the index and the page's level
are still written, since the member may come back. `late-writes.integration.test.ts` tries each write beside an erasure
and names the tables kept clean another way.

A community's server may be slow or gone, and that must neither hold up a deletion nor keep someone from coming back. So
the deletion's first step after its start only moves the member's community grants to `app.group_grant_end`, in one
transaction: what revoking one needs (its server, token and key), sealed, with nothing that names the member or the
community. From then on nothing finds one to use. A grant that does not open, being damaged or under a key this process
lacks, moves too, as it is: it stays sealed to the row it came from, whose name (`sealed_as`) says whose it was and on
which community, and is tried like the others, so a corrected key ring still revokes it. A deletion waits for none of
them. A job revokes each (`community-grant-ends`, every minute): at once, then after 15 minutes, 1, 2, 4, 8 and 8 hours,
or later when the server asks for that. A row goes when its server took the grant back or refused for good, and by 24
hours in any case; the log says how many went without an answer. Such a grant is then forgotten here, though its server
may still count it as valid; one that never opened goes the same way. Without a queue (development, tests) no job runs.
The same job revokes the grant of a member who leaves a community, moved there once the host has let them go, and one
that could not be saved when a community was founded, no sooner than its server asked for. Before the host is asked to
let a member go, that is noted on their grant (`leave_check_at`), and nobody leaves while it can't be. If the grant then
did not move, the job asks the host where they stand, after two minutes and then every 15 until it says: one who has
left has the grant moved, one who is still in keeps it. The host can't be asked about someone who is signed out
everywhere, so seven days after they asked to leave the grant is moved without its word (`leaving_since`), which the log
says. Should they still be in, they go on as before, since no action in a community uses this grant
(`group-host/as-group.ts`); but the community leaves the list if nobody else holds one, and they get no more notices of
requests to join. The host itself ends a grant as its member leaves or is put out (group-host v0.13.0 `group_members.rs`
`cut_off`; `bun run check:communities` asks a real one). The row of someone put out stays here until they leave or
delete their account, and opens nothing. A community is on the list anyone can find while a member holds a grant on it,
so it goes from that list when its founder leaves. Limit: when a grant did not move and its member joined again before
the host was asked, it stays, though the host has ended it; they are a member and it opens nothing. Limit: a grant the
host has issued and the process did not store before it died is known nowhere here, so nothing revokes it.

Once every step is done, this process drops its cached DID document and handle (others
stop using theirs within `IDENTITY_CACHE_TTL_S`, and drop them within the hour). Chat deletes every key backup version before the
Matrix user is deactivated, since the deactivation ends the sign-in that needs.

Every erasure is recorded in `app.erasure_pending` before its first step, so one that stops anywhere finishes without
the member. The write that records a member's own deletion also deletes every session and every agent's tokens and
consents of theirs (a trigger, migration `deletion_start`), in one transaction: from then on no browser or agent acts as
them, and a browser that signs out finds its session gone. A request that found its session just before may still be at
work: an export asks for the session and the user once more right before it answers, in one body, and the database refuses
a late session, passkey, authenticator app, agent consent or agent token (triggers `not_while_deleted`, migration
`late_access`; `late-access.integration.test.ts` tries each and names the tables left out). A passkey confirmed too late
leaves a row under the ended session, which confirms nothing and lapses within five minutes. When a later step does not finish,
`DELETE /me/account` answers 202 and the retry does the rest without them. The start is recorded once: asking again does
not move it. From then on nobody else sees them, even while a later step fails and waits: their page, pictures and plugins
answer others as if they were gone, and people search and the index leave them out. Page and graph work begins no write for them. A retry every five minutes (`createErasureRetry`, 60 s per run) takes up to 20 due DIDs, longest waiting first, finds
each one's Better Auth user older than the erasure, runs the whole erasure again and deletes the user, whose foreign keys
take its sessions, accounts, passkeys, two-factor rows and agent tokens and consents. A DID becomes due 15 minutes after
its erasure began; a failed try waits an hour, doubling to a day. Once the user is gone the row is deleted, so finished
erasures never crowd out a stopped one. Better Auth writes a user and their atproto account in one transaction, and
deletes them in one (`better-auth.ts` `transaction`), so neither is there without the other. A deletion's user is also
looked for by the id the erasure names, so an account row that went alone does not pass for a finished deletion, and
the hourly job `accountless-users` deletes a user that nothing names any more. `backend` lists the DIDs and `backend_auth` finds and deletes the user; neither
reads the other's schema. A member who signs up again after a finished erasure has a newer user and is never touched.

Sign-ups abandoned before the terms were accepted (no agreement, created over 30 days ago, no sign-in in that time) are
queued for the same retry by an hourly sweep (`createSignUpSweep`). Each sign-in touches the atproto account's
`updatedAt`, which outlives the session that sign-out or the session sweep deletes, so it is the last sign-in the sweep
reads. Only users created from 2026-12-15 are swept: the agreement column came with no backfill, so an older user without
one may be a member from before the terms step. The sweep reads them first and asks again as it queues each (`app.sign_up_abandoned`, which fixes the 30 days itself), alone
with the member's rows as the agreement is, so someone who agrees in between is not queued. Queuing a DID already queued changes nothing, so a failing
erasure keeps its spacing between tries; a member's own deletion of a queued sign-up starts then. Agreeing to the terms (`PUT /me/legal`) takes the DID's
turn for an erasure, so it never races a retry that rechecks and erases an abandoned sign-up.

The row names the account it is about (`user_id`, set by the trigger `erasure_about`), so a retry never takes an account
signed up for since for the one that was deleted, whatever the clocks of the API and Postgres say.
**A limit:** a row from before that trigger names no account, and is still told apart by comparing times.

A sign-in takes the DID's `app.erasure_pending` row off (`atproto-plugin.ts` `atprotoCallback`) only after it has
recorded the member's facts; a failure there fails the sign-in and leaves the row. The `app.erased_member` row stays:
someone back from a deletion is signed in, and still gone to everyone else and to every job, until they agree to the
terms. Until then only their account is theirs, to agree, export or delete. A trigger on the agreement removes the row in the same
transaction (`app.come_back`, migration `agreed_comes_back`), closes their page until its level is read again and takes a
queued abandoned sign-up off the queue. Someone who never agrees is an abandoned sign-up like any other: the sweep
clears them after 30 days, and the row stays.
A member's own deletion holds the account's sign-in turn until the user is gone
(`libs/auth/accounts.ts`), clearing the records on their PDS included, so a sign-in beside it waits and then makes a new
account, and a second deletion of the same account finds no session and clears nothing. A sign-in that waits longer than
its turn allows fails and can be tried again. A deletion whose process died or lost its turn is still on record: a sign-in
is refused (`deleting`), its new grant ended, until the retry has deleted the old user. Only an abandoned sign-up comes
back to the user it had. A sign-up after the old user is gone forgets the erasure at once.
Storing a grant does not touch either row. A retry holds the account's sign-in turn, then the DID's turn for an erasure;
a sign-in holds the same sign-in turn from its callback to its session, so the two do not interleave. Both are leases, which
hold no connection while a server is asked and end when their process sleeps
([decision 0026](../../../docs/decisions/0026-long-work-holds-a-lease.md)). A retry that wakes late deletes the user of an
abandoned sign-up only if it is still abandoned, and a deletion does not begin once the account is another user's. An erasure is named by when it was asked for: a try clears rows and records its end only while the
one it began with is on record, and it ends the grants that were stored when it began. Each erasure step starts only within the erasure's deadline, and asks first whether the
turn is still held; without it the erasure stops there and leaves the user for the next try. The member's rows go
only while that erasure is on record, which a sign-in ends, and only once no community grant is left: one stored after
the others were taken out of use stops the try, and the next one takes it (`member-rows.ts`). The erasure stops without the turn
after its last step too: a sign-in may ride on the user by then, and its grant would stay behind without a session. The retry rechecks
in its turn: a user created after the erasure began, or an abandoned sign-up that has since signed in or agreed, means
the member is back and the erasure is off record; no user at all means the erasure finished and the DID stays in
`app.erased_member`. A failed try is logged with its step and attempt number.

## Data export

`POST /me/export` (`modules/account/export.ts`) answers everything unset.sh keeps about the caller, for a session signed
in within the day. That is checked first, so an older one uses up no confirmation; then the request takes the member's
confirmation, once, before anything is gathered. One API process gathers and encodes one export at a time, since a file
can be over 100 MB; while one is under way, any other is told `busy` at once, before its confirmation is taken. The member's own
spaces are read for 29 seconds at most, or until they leave, at the same time as what plugins stored; every call under
way ends then. Web waits 55 seconds for the file. Web asks only when the member presses Download
(`/settings/account/export`, POST only) and never again by itself.

The answer holds the account and its agreements, sign-ins with their addresses, passkeys, the agents they allowed
(Better Auth's `oauthConsent`: client, scopes and times), notifications and the events they were told of, whose they hide, Search and AI choices, new member limits, the
chat account, community grants and plugin data. It also reads, with the member's own grant, their records in each of
their spaces (`SPACE_COLLECTIONS`, following [spaces](../../../docs/protocol/spaces.md)); each of their own spaces has
its entry, named by type and key, also when there are two of one type; one that can't be read, or a type whose spaces can't all be found, is
marked `available: false` rather than failing the export; one read in part has that mark beside an entry with what was read.
A list of spaces or of records that does not
say that it ended, or that fails after its first page, counts as read in part, and so does a space with a record that is
named without its content. A space whose data server no longer lets the member in is marked with nothing read from it.
`coverage.incomplete` names every such part, and a chat server that did not answer; `coverage.outside` lists what is never in the file.
A store of unset.sh that does not answer still fails the whole export. Notifications, noted events and sign-in
addresses past their 30 days stay out also while the sweep is late, and so does what the inbox would not tell the browser that asks
(`notification-store.ts` `openTo`). The chat server is asked for the member's devices and how
many rooms they are in; their messages are encrypted on their devices and are only listed as held.

`sections` labels each part with its source (unset, your PDS, chat server) and how long it is kept, from one table
(`modules/account/held.ts`) whose unset rows must quote the privacy notice's "How long we keep it" (`held.test.ts`).
Secrets stay out: session tokens, the authenticator secret and backup codes, sealed grants and keys, the chat key copy.
So do sealed picture-safety evidence and the public records in the member's repo, which their PDS's own copy holds.

## Records in the member's own account

What unset writes on a member's server, by the place it is in. `libs/postgres/data-list.integration.test.ts` holds this to
the lexicons, to what a sign-in asks for, and to what the export and the deletion go through, so a new record type or
space needs its line here first. "With the records" is a deletion that also asks for
them (`?records=delete`); without it they stay, as the member's own.

| Place                                                                         | Record types                                                                                                                                                                                                                                                  | Export (`POST /me/export`)                                                            | Erase                                                                                   |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `sh.unset.space.private`                                                      | `sh.unset.actor.page`, `sh.unset.card`, `sh.unset.embed.image`, `sh.unset.fence`, `sh.unset.graph.answer`, `sh.unset.graph.block`, `sh.unset.graph.delivery`, `sh.unset.graph.follow`, `sh.unset.graph.friend`, `sh.unset.graph.mute`, `sh.unset.preferences` | Their own space records                                                               | With the records                                                                        |
| `sh.unset.space.private`                                                      | `community.lexicon.bookmarks.bookmark`                                                                                                                                                                                                                        | Their own space records                                                               | With the records, from this space only: one another app keeps in the public repo stays  |
| `sh.unset.space.private`                                                      | `sh.unset.chat.keyBackup`                                                                                                                                                                                                                                     | Not exported (a key)                                                                  | With the records, and when chat is erased                                               |
| `sh.unset.space.followers`, `sh.unset.space.friends`, `sh.unset.space.chosen` | `sh.unset.actor.page`, `sh.unset.card`, `sh.unset.embed.image`, `sh.unset.fence`                                                                                                                                                                              | Their own space records                                                               | With the records                                                                        |
| `sh.unset.space.inbox`                                                        | `sh.unset.graph.followRequest`, `sh.unset.graph.friendRequest`, `sh.unset.graph.notice`, `sh.unset.friendship.request`, `sh.unset.friendship.response`                                                                                                        | Not exported (in the member's inbox, others' records; in others' inboxes, about them) | With the records: what they wrote in others' inboxes. What others wrote in theirs stays |
| `sh.unset.space.plugin`, one for each plugin                                  | `sh.unset.plugin.value`                                                                                                                                                                                                                                       | What each plugin stored                                                               | With the records. Removing a plugin leaves them; the member deletes them in Settings    |
| `sh.unset.space.plugin`, one for each plugin                                  | `sh.unset.fence`                                                                                                                                                                                                                                              | Not exported (a count of changes)                                                     | With the records                                                                        |
| Public repo                                                                   | `sh.unset.actor.page`, `sh.unset.actor.profile`, `sh.unset.actor.style`, `sh.unset.card`, `sh.unset.declaration`, `sh.unset.embed.image`, `sh.unset.gallery`, `sh.unset.graph.follow`, `sh.unset.graph.friend`                                                | Not exported (the repo's own copy has them)                                           | With the records                                                                        |
| A community's repo                                                            | `sh.unset.atgrp.joinForm`                                                                                                                                                                                                                                     | Not exported (the community's, public)                                                | Not deleted: the community's. One in the member's own repo goes with the records        |

### A space another app opened

Every write to a space of the member's first asks their server who may read it, unless unset made the space in that same
step or the write only takes away ([spaces](../../../docs/protocol/spaces.md#a-spaces-rules-are-read-before-each-write)).
When it lets in more than unset's own rules, `pdsCall` tells the member (`wiring/space-notices.ts`), takes that back, and
runs the operation once more from its start. When that is not possible the operation is refused with `failed` and
`pds.space_open` is logged, without an account. The notice comes first: `insertState` says whether it was stored, an equal
one is there, or neither, and in the last case nothing is changed.

The graph job looks at all of a member's spaces on their first visit of a day (`onceADay` in `modules/graph/jobs.ts`), in the
member's turn and remembered in the process: a restart looks again.

## Data list

Every store that holds something about a member, and what happens to it. Retention matches the privacy notice's "How
long we keep it" (`apps/web/src/lib/legal/privacy.md`). The backup column is set by the backups work (P05).
`libs/postgres/data-list.integration.test.ts` compares the list with the migrated database, the Valkey keys and the job
queues, so a new one needs its line here first.

`app.picture_hash` names nobody, but its hashes are not anonymous: whoever has the same file can compute them, and a
public picture's address holds its SHA-256. So the row says no more than what the screen needs, only `backend` reads it,
and it ends by itself.

| Store                                                                                                                                                                                                                                                                          | Export (`POST /me/export`)                                                                                                                      | Erase (account deletion)                                                        | Expiry                                                                                                                                                                                                                                                                                                                                                                    | Backup        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `auth.user`, `account`, `passkey`, `twoFactor`                                                                                                                                                                                                                                 | Account, agreements, security email, passkeys (secrets left out)                                                                                | User deleted; foreign keys cascade                                              | Abandoned sign-up (no terms, no sign-in for 30 days, created from 2026-12-15) queued hourly for the erasure retry                                                                                                                                                                                                                                                         | Set by P05    |
| `auth.session`                                                                                                                                                                                                                                                                 | Sign-ins and their addresses                                                                                                                    | Deleted as the erasure starts, before the grant                                 | Until sign-out, or 6 to 7 days after the last use, as a use moves the end once a day; never used, an hour, and then the next hourly pass; address 30 days at most; the browser it was made for, by its nonce's hash, until its first use                                                                                                                                  | Set by P05    |
| `auth.oauthConsent`, `oauthAccessToken`, `oauthRefreshToken`, `oauthClient`                                                                                                                                                                                                    | Agent consents (tokens left out)                                                                                                                | Cascaded with the user                                                          | Tokens deleted within an hour of expiry; consents until revoked                                                                                                                                                                                                                                                                                                           | Set by P05    |
| `auth.verification`                                                                                                                                                                                                                                                            | Not exported (codes and step-ups)                                                                                                               | Member's keys deleted (`forgetVerifications`)                                   | Email codes 10 minutes; others by their `expiresAt`; that a deletion has begun, with a hash of the ways to confirm the member had, and that one leaves records, until the account is gone; the sign-in a browser has open, by its nonce's hash, an hour; that a deletion was asked for, by the DID's hash, so that no sign-in from before it makes a new account, an hour | Set by P05    |
| `auth.oauthClientAssertion`                                                                                                                                                                                                                                                    | Not exported (names no member)                                                                                                                  | Not applicable                                                                  | By its `expiresAt`                                                                                                                                                                                                                                                                                                                                                        | Set by P05    |
| `auth.jwks`, `oauthResource`, `oauthClientResource`                                                                                                                                                                                                                            | Not exported (unset's own keys and resources; no member)                                                                                        | Not applicable                                                                  | Not about a member                                                                                                                                                                                                                                                                                                                                                        | Set by P05    |
| `app.oauth_session`                                                                                                                                                                                                                                                            | Not exported (sealed grant)                                                                                                                     | Grant ended                                                                     | Ends with the last session                                                                                                                                                                                                                                                                                                                                                | Set by P05    |
| `app.oauth_state`                                                                                                                                                                                                                                                              | Not exported (sealed sign-in under way)                                                                                                         | Not deleted; expires                                                            | An hour at most past its expiry, by the hourly sweep                                                                                                                                                                                                                                                                                                                      | Set by P05    |
| `app.notification`                                                                                                                                                                                                                                                             | Notifications                                                                                                                                   | Deleted, and others' follow and friend notifications naming the member          | 30 days                                                                                                                                                                                                                                                                                                                                                                   | Set by P05    |
| `app.notification_account_seen`, `notification_session_seen`                                                                                                                                                                                                                   | Not exported (when the inbox was last opened)                                                                                                   | Deleted                                                                         | Account: until deletion. Session: 30 days                                                                                                                                                                                                                                                                                                                                 | Set by P05    |
| `app.discoverability`                                                                                                                                                                                                                                                          | Search and AI choices                                                                                                                           | Deleted                                                                         | Until turned off                                                                                                                                                                                                                                                                                                                                                          | Set by P05    |
| `app.member_trust`                                                                                                                                                                                                                                                             | New member limits                                                                                                                               | Deleted                                                                         | Until deletion                                                                                                                                                                                                                                                                                                                                                            | Set by P05    |
| `app.chat_account`                                                                                                                                                                                                                                                             | Chat                                                                                                                                            | Deleted after the chat server is erased                                         | Until deletion                                                                                                                                                                                                                                                                                                                                                            | Set by P05    |
| `app.chat_jti`                                                                                                                                                                                                                                                                 | Not exported (a used ticket; names no member)                                                                                                   | Not applicable                                                                  | Until the ticket could no longer pass                                                                                                                                                                                                                                                                                                                                     | Set by P05    |
| `app.chat_session_end`                                                                                                                                                                                                                                                         | Not exported (a session that no longer exists)                                                                                                  | Kept until the chat door has ended the session                                  | 30 days at most                                                                                                                                                                                                                                                                                                                                                           | Set by P05    |
| `app.group_grant`                                                                                                                                                                                                                                                              | Communities                                                                                                                                     | Moved to `app.group_grant_end`                                                  | Until the member leaves or deletion, at most seven days after they asked to leave                                                                                                                                                                                                                                                                                         | Set by P05    |
| `app.group_grant_end`                                                                                                                                                                                                                                                          | Not exported: names nobody, but for the DIDs of a grant that did not open                                                                       | Revoked at each community's server, then deleted                                | 24 hours, revoked or not                                                                                                                                                                                                                                                                                                                                                  | Set by P05    |
| `app.replaced_grant`                                                                                                                                                                                                                                                           | Not exported (sealed grant, and the server that gave it)                                                                                        | Ended at the server and deleted with the grant                                  | Once the server ended it. At most five of one account: past that the oldest is forgotten here, and can live at its server until it expires there. Selected for at most 7 days, removed at the next hourly pass                                                                                                                                                            |
| `app.work_lease`                                                                                                                                                                                                                                                               | Not exported (a lock on running work, usually named by a DID)                                                                                   | Not deleted: sooner than an hour would break the leases' order                  | Deleted by an hourly job once unused for an hour                                                                                                                                                                                                                                                                                                                          | Set by P05    |
| `app.picture_hash`                                                                                                                                                                                                                                                             | Not exported (the SHA-256 and PDQ hashes of a picture file, and the day it was last looked at; no account, address or place)                    | Not deleted: it does not say whose picture it was                               | Deleted by a daily job a year after the picture was last looked at                                                                                                                                                                                                                                                                                                        | Set by P05    |
| `app.plugin_installation` and plugin data                                                                                                                                                                                                                                      | Plugins; fails when the values cannot be read                                                                                                   | Deleted (`forgetPlugins`); unfinished until then                                | Until the plugin is removed                                                                                                                                                                                                                                                                                                                                               | Set by P05    |
| `app.plugin_deletion`                                                                                                                                                                                                                                                          | Not exported (work queue; the member's data server holds the values)                                                                            | Deleted                                                                         | Until the deletion it stands for is finished                                                                                                                                                                                                                                                                                                                              |
| `app.plugin_switch`                                                                                                                                                                                                                                                            | Not exported (which packages may run; the plugin author's DID and the operator's name)                                                          | Kept, also when the author's own account goes: the record of approvals          | Kept: the newest row decides, the older ones say who approved what                                                                                                                                                                                                                                                                                                        | Set by P05    |
| `app.plugin_restore`                                                                                                                                                                                                                                                           | Not exported (when the database was restored; nothing of a member)                                                                              | Kept: it names nobody                                                           | Kept: after a restore a plugin with no approval on record is off                                                                                                                                                                                                                                                                                                          | Set by P05    |
| `app.profile_level`                                                                                                                                                                                                                                                            | Not exported (follows the page record)                                                                                                          | Deleted with the rows; closed again at the next sign-in                         | Until deletion                                                                                                                                                                                                                                                                                                                                                            | Set by P05    |
| `app.page_narrowing`                                                                                                                                                                                                                                                           | Not exported (work queue; the PDS holds the level and the card)                                                                                 | Deleted                                                                         | Unfinished: until done. Finished: the repo revision, until the account is deleted. One row keeps the repo head the last commit was built on                                                                                                                                                                                                                               |
| `app.page_unpublished`                                                                                                                                                                                                                                                         | Not exported (work queue)                                                                                                                       | Deleted                                                                         | Until the publication is done, minutes as a rule; while a picture that cannot be moved is there                                                                                                                                                                                                                                                                           | Set by P05    |
| `app.graph_due`, `appview.page_change`                                                                                                                                                                                                                                         | Not exported (work queues)                                                                                                                      | Deleted                                                                         | Cleared with the work, an inbox `place` included (names nobody; a digest for a follower whose server is away); a page nobody can read stays until it can                                                                                                                                                                                                                  | Set by P05    |
| `app.access_ended`                                                                                                                                                                                                                                                             | What the member asked for, not what others ended with them, nor a list being checked                                                            | Deleted, but what others took from them stays: both DIDs and the action         | Until the records of whoever asked say the same, or that person deletes their account                                                                                                                                                                                                                                                                                     | Set by P05    |
| `app.erasure_pending`                                                                                                                                                                                                                                                          | Not exported                                                                                                                                    | Written: the DID and its user id, until the retry confirms the erasure finished | Deleted when the erasure is done or at the next sign-in                                                                                                                                                                                                                                                                                                                   | Set by P05    |
| `app.erased_member`                                                                                                                                                                                                                                                            | Not exported                                                                                                                                    | Written: the DID, and the names of the plugins they had installed               | Deleted when they agree to the terms again; the plugins once what those stored is cleaned, a day or more later                                                                                                                                                                                                                                                            | Set by P05    |
| `appview.record`, `appview.account`                                                                                                                                                                                                                                            | Not exported (the PDS holds the records)                                                                                                        | Deleted; the indexer skips the DID                                              | Deleted with the account at its host                                                                                                                                                                                                                                                                                                                                      | Set by P05    |
| `appview.reader_turn`                                                                                                                                                                                                                                                          | Not exported (one number for the whole service; names no member)                                                                                | Not applicable                                                                  | Kept: one row                                                                                                                                                                                                                                                                                                                                                             | Set by P05    |
| `door.browser`, `chat_setup`, `passkey`, `retired_passkey`, `prf_salt`                                                                                                                                                                                                         | Not exported                                                                                                                                    | `eraseAtDoor`                                                                   | Until deletion                                                                                                                                                                                                                                                                                                                                                            | Set by P05    |
| `door.push`, `retired_challenge`, `passkey_challenge`                                                                                                                                                                                                                          | Not exported                                                                                                                                    | Cascaded with `door.browser`                                                    | With the browser's chat session                                                                                                                                                                                                                                                                                                                                           | Set by P05    |
| `door.jti`                                                                                                                                                                                                                                                                     | Not exported (a used ticket; names no member)                                                                                                   | Not applicable                                                                  | A minute past the ticket's expiry, at the next ticket                                                                                                                                                                                                                                                                                                                     | Set by P05    |
| Synapse and its media in RustFS                                                                                                                                                                                                                                                | Devices and joined rooms; messages listed as held, encrypted                                                                                    | Key backups deleted, user deactivated with erase, uploads deleted               | Chat sessions 24 hours; history until deleted                                                                                                                                                                                                                                                                                                                             | Set by P05    |
| Valkey `image-draft:`, `image-draft-size:`, `image-draft-hashes:`                                                                                                                                                                                                              | Not exported (a picture not saved yet, and its hashes)                                                                                          | Expires on its own                                                              | A day                                                                                                                                                                                                                                                                                                                                                                     | Not backed up |
| Valkey `image-drafts-day:`, `trust-day:`                                                                                                                                                                                                                                       | Not exported (counts of one day)                                                                                                                | Expires on its own                                                              | Two days                                                                                                                                                                                                                                                                                                                                                                  | Not backed up |
| Valkey `agent-budget:`                                                                                                                                                                                                                                                         | Not exported (a count of one hour; the key has the user id)                                                                                     | Expires on its own                                                              | An hour                                                                                                                                                                                                                                                                                                                                                                   | Not backed up |
| Valkey `plugin-notices:`, `plugin-bookmarks:`                                                                                                                                                                                                                                  | Not exported (a count of one hour; the key has the DID and a plain hash of the plugin's name)                                                   | Expires on its own                                                              | An hour                                                                                                                                                                                                                                                                                                                                                                   | Not backed up |
| Valkey `plugin-values:`                                                                                                                                                                                                                                                        | Not exported (a count of one hour; the key has the DID)                                                                                         | Expires on its own                                                              | An hour                                                                                                                                                                                                                                                                                                                                                                   | Not backed up |
| Valkey `plugin-run-leases:`                                                                                                                                                                                                                                                    | Not exported (runs under way)                                                                                                                   | Expires on its own                                                              | When the last run's time is up                                                                                                                                                                                                                                                                                                                                            | Not backed up |
| Valkey `picture-check:`                                                                                                                                                                                                                                                        | Not exported (a moderation verdict, clear or refused, by hash of the record and picture; names no member)                                       | Not applicable                                                                  | Five minutes                                                                                                                                                                                                                                                                                                                                                              | Not backed up |
| Valkey `picture-screen:`                                                                                                                                                                                                                                                       | Not exported (the known-abuse screen's verdict, clear or refused, by hash of the account and picture; names no member)                          | Not applicable                                                                  | 30 days                                                                                                                                                                                                                                                                                                                                                                   | Not backed up |
| Valkey `picture-screens:`                                                                                                                                                                                                                                                      | Not exported (counts of one hour; a key has the DID, one is for all)                                                                            | Expires on its own                                                              | An hour                                                                                                                                                                                                                                                                                                                                                                   | Not backed up |
| Valkey `report:`                                                                                                                                                                                                                                                               | Not exported (a keyed hash; names no one)                                                                                                       | Expires on its own                                                              | 7 days                                                                                                                                                                                                                                                                                                                                                                    | Not backed up |
| Jobs `oauth-state`, `work-lease`, `community-grant-ends`, `community-founder-ends`, `evidence`, `evidence-reports`, `notifications`, `erasures`, `abandoned-sign-ups`, `accountless-users`, `agent-tokens`, `sessions`, `replaced-grants`, `plugin-consents`, `picture-hashes` | Not exported (names no member)                                                                                                                  | Not applicable                                                                  | Waiting: until it ran, no limit. Ended: 15 minutes once done, a day once given up                                                                                                                                                                                                                                                                                         | Not backed up |
| Jobs `page`, `graph`, `plugin-leftovers`                                                                                                                                                                                                                                       | Not exported (a DID with work to do)                                                                                                            | Expires on its own                                                              | Waiting: until it ran, no limit. Ended: 15 minutes once done, a day once given up                                                                                                                                                                                                                                                                                         | Not backed up |
| Jobs `index-compare`, `index-confirm`                                                                                                                                                                                                                                          | Not exported (a DID whose public records are to be compared with its PDS)                                                                       | Expires on its own; one still waiting finds no records and asks nobody          | Waiting: until it ran, no limit. Ended: 15 minutes once done, a day once given up                                                                                                                                                                                                                                                                                         | Not backed up |
| Jobs `plugin-event`                                                                                                                                                                                                                                                            | Not exported (the event, its time, the plugin, the installation's version and the DID)                                                          | Expires on its own; one still waiting runs nothing                              | Waiting: until it ran, no limit. Ended: 15 minutes once done, a day once given up                                                                                                                                                                                                                                                                                         | Not backed up |
| Jobs `deletion-warning`                                                                                                                                                                                                                                                        | Not exported (the user whose deletion warning could not be sent)                                                                                | Expires on its own; one still waiting finds no request and sends nothing        | Waiting: until it ran, some four hours at most once started. Ended: 15 minutes once done, a day once given up                                                                                                                                                                                                                                                             | Not backed up |
| Jobs `picture-screen`                                                                                                                                                                                                                                                          | Not exported (a picture's address with its owner's DID, and the reader's DID for one on a community's tab)                                      | Expires on its own; one still waiting finds no picture                          | Waiting: until it ran, about an hour at most for its turn and two minutes for its tries. Ended: 15 minutes once done, a day once given up                                                                                                                                                                                                                                 | Not backed up |
| Member's PDS (repo and spaces)                                                                                                                                                                                                                                                 | Their own space records; the repo is the PDS's own copy                                                                                         | Not deleted: the member's                                                       | Theirs to keep                                                                                                                                                                                                                                                                                                                                                            | Theirs        |
| `evidence.package`                                                                                                                                                                                                                                                             | Not exported (sealed, by decision). `unreported`: the account of a match whose report the moderators have not taken, sealed, to report it again | Outside deletion, by decision                                                   | 21 days after police notification, or on dismissal; a warning after 7 days unreviewed. `unreported`: cleared once the report is taken, at the latest with the package; a warning each hour from the first                                                                                                                                                                 | Set by P05    |
| `evidence.access`                                                                                                                                                                                                                                                              | Not exported (who opened evidence, and why)                                                                                                     | Outside deletion, by decision                                                   | Never: the log of who opened what, by moderator, stays                                                                                                                                                                                                                                                                                                                    | Set by P05    |
| Container logs (journald)                                                                                                                                                                                                                                                      | Not exported (no IP or account identifier in ours; a line from `warn` up of a server we do not write can still name a member)                   | Not applicable                                                                  | 30 days (`MaxRetentionSec`)                                                                                                                                                                                                                                                                                                                                               | Not backed up |
| `appview.left_repo`                                                                                                                                                                                                                                                            | Not exported (that Tap was told to forget the account)                                                                                          | Written: the DID, with the deletion or when a record is missing                 | Deleted once the member is back and Tap was seen to read their repo again, ten minutes at least                                                                                                                                                                                                                                                                           | Set by P05    |
| `appview.comparison`                                                                                                                                                                                                                                                           | Not exported (the DID at which the comparison of everyone was cut off)                                                                          | Kept until the next comparison of everyone goes on from there                   | Deleted once a comparison of everyone went through                                                                                                                                                                                                                                                                                                                        | Set by P05    |
| `appview.comparison_pass`                                                                                                                                                                                                                                                      | Nothing personal: when the last comparison of everyone began and ended, what it put right, and since when another is wanted                     | Kept                                                                            | One row, written over by each                                                                                                                                                                                                                                                                                                                                             | Not needed    |
| `appview.comparison_due`                                                                                                                                                                                                                                                       | Not exported (that the account's public records are to be compared with its PDS)                                                                | Deleted                                                                         | Deleted once a comparison went through                                                                                                                                                                                                                                                                                                                                    | Set by P05    |
| `appview.deletion`                                                                                                                                                                                                                                                             | Not exported (the revision of their last public delete or return: it shows roughly when, and not what)                                          | Deleted; the indexer skips the DID                                              | Kept while the account is known                                                                                                                                                                                                                                                                                                                                           | Set by P05    |
| `app.notification_event`                                                                                                                                                                                                                                                       | Which events they were told of                                                                                                                  | Deleted, and others' about the member                                           | 30 days                                                                                                                                                                                                                                                                                                                                                                   | Set by P05    |
| `app.notification_choices`                                                                                                                                                                                                                                                     | Notification settings                                                                                                                           | Deleted                                                                         | Until deletion                                                                                                                                                                                                                                                                                                                                                            | Set by P05    |
