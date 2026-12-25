---
title: Portable friendships
description: Private friendship records, inbox handshakes, and native content audiences.
params:
  doc_kind: reference
---

# Portable friendships

This describes the friendship implementation in this working tree. It is an application protocol built on AT Protocol spaces, not an AT Protocol community standard. The Lexicons have not been published. Compatibility has been tested with synthetic accounts and fixtures; live interoperability with another app remains to be verified.

## The model

Each person owns their relationship records in `sh.unset.space.private`. Requests and notices travel through the recipient's `sh.unset.space.inbox`, in the **sender's** space repository. Each person separately controls read access to their content through `sh.unset.space.friends`, using `com.atproto.memberspace.policy`. Neither participant modifies the other's private records or grants.

```mermaid
sequenceDiagram
    participant A as Alice's app
    participant AP as Alice's PDS
    participant BP as Bob's PDS
    participant B as Bob's app
    A->>BP: Discover public declaration
    A->>AP: Save private pending friendship
    A->>AP: Write request in Alice's repo within Bob's inbox
    B->>BP: Read request and explicitly accept
    B->>BP: Journal decision, save answer and friendship, grant content read
    B->>BP: Write acceptance notice in Bob's repo within Alice's inbox
    A->>BP: Read the matching notice
    A->>AP: Save friendship, grant content read
```

A private accepted record is local state, not publicly verifiable proof of mutual friendship. Native membership controls access; the application implements consent and synchronization. The public declaration reveals support and an inbox address, not friends or private audiences.

## Discovery

Read `sh.unset.declaration/self` from the recipient's public repository, resolving its DID and PDS. It holds the address of the inbox and nothing else:

```json
{
  "$type": "sh.unset.declaration",
  "inbox": "at:space/did:plc:example/sh.unset.space.inbox/self"
}
```

Replace the illustrative DID with the owner's real DID. A reader accepts only the deterministic inbox belonging to that owner. Missing declarations, unsupported ones, and unreachable hosts are separate discovery results. There is no version field: a protocol that today's readers could not follow takes a new record type. A compatible recipient need not have an Unset account. Creating/ensuring the inbox publishes this declaration when the OAuth grant permits it.

## Records and authority

| Record                           | Location and author                  | Purpose                                              |
| -------------------------------- | ------------------------------------ | ---------------------------------------------------- |
| `declaration/self`               | Owner's public repo                  | Inbox discovery                                      |
| `graph.friend/<peer DID>`        | Owner's private space                | `pending`, `accepted`, or `ended` state              |
| `friendship.request/<TID>`       | Asker's repo inside recipient inbox  | Not in use yet: one request; its key is its identity |
| `friendship.response/<TID>`      | Writer's repo inside the other inbox | Not in use yet: accepted or declined; the same key   |
| `graph.friendRequest/self`       | Sender's repo inside recipient inbox | Explicit request; subject is recipient               |
| `graph.answer/friend:<peer DID>` | Owner's private space                | Approved/denied decision about incoming request      |
| `graph.notice/<TID>`             | Sender's repo inside recipient inbox | Acceptance, decline, or ending; subject is recipient |
| `graph.delivery/<TID>`           | Sender's private space               | Durable decision/notice awaiting completion          |

All names above have the `sh.unset.` prefix. The source Lexicons for [friendships](../../packages/lexicons/lexicons/sh/unset/friendship/) and the [graph](../../packages/lexicons/lexicons/sh/unset/graph/) define exact validation. Use authenticated writer identity from the space repository to identify the sender; the notice's `subject` is not its author.

## The request and the response

**Not in use yet.** These two records are proposed in [0034](../decisions/0034-friendships-other-apps-can-read.md). unset
has the code and keeps it switched off: it neither writes nor reads them until that record is accepted. Until then a
friendship is made with `graph.friendRequest` and `graph.notice`, as the rest of this page describes. The section below
says how the new records work once they are on.

Two people are friends while a request and an accepted response to exactly that request exist, and neither of them has
declined it. An app needs only its own member's permission for its part: it reads what lies in that member's inbox and
writes in that member's own repository. The private `graph.friend` record is what unset keeps for itself beside this.

- **A request** is created once under a new key and never changed. Sending it again uses the same key and content.
- **A response** has the request's key and names it by address and version. The person asked accepts or declines. The
  asker withdraws, or ends the friendship, with a declined response that names their own request, and then deletes the
  request. So either of them can end it, whatever the other's app does.
- **An acceptance is only created**, never written over a response that is there, so a late retry cannot undo a no. A
  no is written over an acceptance.
- **A record that is missing ends nothing.** A repository can lose records when it moves. Only a declined response ends
  a friendship.
- **An acceptance counts only for the version that was sent.** A refusal counts for any version.
- **A request is told apart by its whole address, not by its key.** Whoever was asked can ask back under the same key. Then one
  person's responses to both lie in one place, and the later replaces the earlier. So a response about the one request says
  that it is not known what was said to the other, and nobody is let in. Two who are friends already stay friends then, even
  if what was replaced had ended it. That has to be settled before the switch-on. Neither request is accepted or ended by an answer to the
  other, unless the friendship notes both.
- **The page has to name the version as well.** An address says where a request lies, not what it says, and another app may
  write other contents under the same key. Today the page names a request in this form by its key alone. Before the
  switch-on that name has to hold the address and the version (`cid`). Both have to be compared with what lies there, under
  the lock and before anything is written, for a yes and for a no. The acceptance has to name exactly that version, a no
  kept for later has to keep it, and a request rewritten since is `friendship_changed`.
- **A response is ignored** when its key is not the request's, when it names a request that is not between the two, when
  someone accepts their own request, or when its `status` is unknown.
- **Only the newest request** someone left counts, in either form.
- **A no to one of two crossed requests holds for both.** Where one person accepted the other's request in the moment that
  theirs was declined, their acceptance is taken back, so that nobody is a friend on one side alone.

Each visit leaves up to three of the member's acceptances again, others each time, in case one was lost.

A refusal may be written by another app, and then unset's own records still say `accepted`. It is noticed when the inbox it lies
in is read, with that person's sign-in: it is recorded as ended by its writer in `app.access_ended`, holds for both at once, and
is finished on the writer's own visit. Before anyone is let in or put back on a friends list, both people's responses are read
again; a refusal ends the friendship, and one that cannot be read lets nobody in. That goes for the asker
who learns of an acceptance too, from the response or from the other person's friend record: their own withdrawal would lie in the
other person's inbox, so without that person's sign-in they stay waiting, and unset looks again within the hour.

The earlier notice that ends a friendship is taken the same way, whoever's app wrote it. It counts for the friendship its writer's
own record is of: the one with that request id, or, where neither has an id, one that is no newer than the notice. It has to lie
in the writer's own repository. How long access can last is in [0034](../decisions/0034-friendships-other-apps-can-read.md#how-long-an-ended-friendship-can-still-give-access).

### Next to the earlier records

These records need permissions of their own. A member who has not agreed to them yet is answered `scope_missing` when they ask
or accept, and has to sign in again. What they asked for waits: it is sent, and lets someone in, on the first visit after that,
within an hour. Ending works without it, for both people in unset. `graph.friendRequest` and `graph.notice` are still read, and
a request in the earlier form is answered in it.

A friendship that only the earlier records hold is carried over when both have agreed: on a visit, the one who asked
creates the request, for up to ten friends at a time, and the other accepts it on their next visit. The friendship holds
throughout, and ending it works at every point. **Known limit:** where both of two crossed requests were accepted, neither
side can tell who asked, so that friendship stays on the earlier records.

## Identity and lifecycle rules

1. A new request gets a nonempty `requestId`, at most 128 characters. Unset takes only printable ASCII characters in one; a record with another is treated as having none. Repeated sends of the same pending request preserve its ID and creation time. Saving pending state precedes remote delivery, so the worker can recover a failed send.
2. Accept only a real request authored by that peer and addressed to the owner. Refuse self-requests and blocked peers. Synchronize existing notices before accepting a new request. An answer names the request the page showed, by its `requestId`, or by the version of the record where it has no usable ID. If that request was withdrawn, answered or replaced since, the answer is refused (`friendship_changed`) and the one that waits stays as it is. So is accepting one that the owner's own setting hides by now. A no that is kept for later, because a data server is away, keeps that name too. Where the request has no usable ID and cannot be read then, nothing is done and the owner is asked to try again: nothing else tells whether it is still the same one. A mute only hides a request, so the owner can still accept one from a page they have open.
3. Ordinary acceptance echoes the request identity. If both people have pending requests, explicit acceptance chooses the lexicographically smaller ID as the canonical friendship ID. Crossing requests alone do not grant access.
4. `peerRequestId` on a notice targets the recipient's exact original pending request when it differs from the canonical ID. Store that peer identity on the accepting person's friend record and durable delivery. An unrelated ID cannot accept or end a newer attempt. An answer retains the original incoming ID; `delivery.responseTo` preserves it across recovery.
5. Save the delivery intent before applying acceptance or withdrawal. Retry the same notice key and payload. Recovery repairs the private answer, friend state, and native membership before completing delivery. Repeating an already completed answer does not create another notice. A notice can still be lost, with a data server that was moved for example: while a request waits, the asker's visit, and asking again, also read the other person's own friend record where unset holds their grant, and an acceptance there completes the friendship. Each visit also compares the member's friends list with their friend records. A friend who is missing is put back, unless either person ended the friendship, blocked the other or is erased; someone on the list without an accepted record is taken off. Before someone is put back the visit also looks for an ending another app left: a notice that ends this friendship in either inbox, or the other person's own friend record. If one of these says so, the friendship ends; while one cannot be read, for example because the other person has signed out of unset or their app wrote something unset does not know, they stay off the list. So the friend record decides, not the list: an app that ends a friendship has to end that record or send the notice, as taking the person off the list alone does not last.
6. Ending writes an `ended` tombstone and removes local friends-content membership before attempting remote delivery. Cancel queued acceptance for that attempt. Declining a request whose acceptance is still queued does the same if the friend record already says `accepted`, and is an ordinary decline if not; it leaves a `graph.answer` that is `denied` with `until`, as [lifting a block](#lifting-a-block) does. An unreachable recipient does not prevent local withdrawal. In unset an ending holds for both people, and in the lists both publish, before any of these writes: it is recorded in `app.access_ended` first and finished by the graph job ([0025](../decisions/0025-ended-access-holds-before-the-records-say-so.md)). A new friendship requires a new request identity. When the other person had accepted, a request of theirs that crossed this one is marked as answered with a no, so that nobody can accept it later.
7. Apply ending notices before acceptances in a synchronization batch. A tombstoned attempt cannot be restored by delayed acceptance. The API displays `ended` as no friendship. An ending the owner holds no friend record for writes none, unless it ends an acceptance still in their deliveries: the notice may have been read before the owner's records went, by an erasure for example. The request it ends is neither shown nor accepted while the notice lies beside it, and no request is shown while its sender's notices cannot be read. An `ended` record keeps `peerRequestId`, so a notice that ended a crossed request is recognised again when removing the membership failed. The page names the friendship it shows when it is ended there: by the ID of its request and by whose request it is (`mine:` or `theirs:` before the ID), as the person who was asked can use the same ID for a request of their own. Where the record does not say whose it was, the page says just that (`unsaid:`), and ends only a friendship of which the record does not say it either. The ID alone names none, nor does a form without a name: nothing is ended. The answer to a request names it, so the page can take it back before it has read it. Where the two have another one by then, nothing is done and the API answers `friendship_changed`, so an old page ends no newer friendship and withdraws no newer request. While the member's data server is away the ending holds at once, and is dropped if the record turns out to be of another friendship. The same holds where their own record is gone. Then the named friendship ends for the other person as well, and a yes to a newer request that is on its way stands. Only what unset ends itself needs no name, as when a member blocks the other person: that ends whichever friendship there is.
8. Whoever writes a notice chooses its date and IDs, so they do not decide who stays on the owner's list. In the owner's own friend record a date later than now becomes the time it was read. Legacy records without IDs use timestamp ordering only against other unversioned records. Unversioned notices cannot mutate identified attempts. New writers always issue IDs; legacy peers do not provide the same stale-message guarantees.
9. A friendship answers every request between the two that was made before it, whichever of two that crossed was accepted. On the next visit such a request is marked as answered in the reader's own `graph.answer`, its notification is taken back, and it is not listed again after the friendship ends. A request made since is listed: only somebody whose own side no longer has the friendship can ask again. A no to a friend ends nothing. The API answers `already_friends`, also when the friendship came from the other person's yes after the page was drawn, and the page leads to ending it. A yes of the member's own that is still under way is taken back instead (rule 6).

The delivery record is a write journal as well as an outbox. A failed response after persisting intent can still finish during recovery. Unknown delivery kinds are retained and ignored for forward compatibility. So are `follow-ended` and `follower-removed`: such a record is kept with the notice, because nothing else tells its sender the notice's key, and once a follow is gone, whose inbox holds it. A completed delivery about a friendship becomes a `friend-notice` for the same reason, with only the person and the date. These records go when the sender deletes what unset saved, after that inbox is cleared, and are in the sender's export. Ended friend records remain as tombstones. When withdrawal delivery completes, the sender removes its old request if it still belongs to the current attempt. Old queued endings do not remove a newer request or revoke newer local membership.

## Ending something while a server is away

A block, an unfollow, the end of a friendship and a removed follower take the person off every list that can be reached. A
list that fails does not keep the others from being tried, and neither does an inbox that is away. The ending is finished
only once all of it is done, and until then the graph job goes on with it. The access goes first; the notice that tells the
other person comes after it, and one that cannot be delivered is tried again. For a block that means the member may read
that it is still being carried out while the other person's server is away. A member who lifts the block in that time ends
the wait, and the notice is not sent.

Only somebody who followed is told of a block, as one who was taken off the followers. That they followed is noted before
they are off the list. Where neither the list nor their own record can be read, the block holds and stays unfinished until
one of them says it, for a week at most. Nobody is told only because it is not known.

**A friend who is missing from the list** is put back once it is known that neither of the two ended the friendship. A
visit asks up to ten of them at once and holds nothing up while it waits. One whose server does not answer is asked again
later, after half a minute at first and an hour at most, and stays off the list until then. All of it is read once more
right before anyone is put back.

## Lifting a block

Lifting a block removes the block and lets the person write to the inbox again. It does nothing else. No follower, friend
or request from before the block comes back, and neither does a follow or request made **while** blocked: the person has to
follow or ask anew. Nobody follows, or asks to be friends with, someone they blocked.

The person is not told of the block, so their own side keeps looking as it did: a request looks like one nobody has
answered yet, and a follow looks made. They get the answers of someone who was only taken off the followers, also when the
owner takes no requests, or when their server is away or refuses one step: unset makes the same reads and writes for them,
and where anyone else is put on the followers list, they are taken off it. **Known limit:** a server that takes one of
those two changes and not the other still answers them differently, and so may the time it takes. They ask anew by
withdrawing the request first, or by unfollowing.

The block is finished before it is lifted, whoever made it. If another app wrote it, or finishing it stopped half-way, the
friendship, the member's own follow and the places on their lists end first. The block stays when that fails. It also
stays when either of the two ended anything, with anyone, after the unblock was asked for: a newer block is never lifted
by an older unblock, even one that lost its lock on the way. The member is then told that it could not be done and to try
again. What is kept of an ending once it is finished says when, not with whom, so an unrelated one counts too.

A request that has already left cannot be called back. What each kind does when it arrives after a newer block:

- **The member's own records** (the block, a follow, a friendship): the server refuses it. Each write ends the space's
  [fence](../decisions/0024-a-fence-orders-writes-to-a-members-spaces.md), and an ending ends it before it reads what there
  is to end. **Not yet for every sign-in:** one from before the fence may not write it, so its changes go without, and a late
  one lands. That ends with the reset that ends those sign-ins, when this fallback is removed.
- **A list** (followers, friends, chosen people, who is barred from the inbox): the server takes it, as a member list has no
  such condition. The block counts in unset all along, and the graph job mends the list:
  - Someone put on an audience's list late can read that audience's cards through another app until they are taken off. The
    list is looked at 45 seconds, 10 minutes and 24 hours after the change was asked for. A data server that keeps running
    (`@atproto/pds` 0.6.0) has carried out or refused the write within about nine minutes: our call and its retries take 15
    seconds, the proof sent with it is good for about three minutes, Node waits five for the rest of the request, and a busy
    database is tried for five seconds. So **access given late ends at the 10 minute look**, or later when the server does not
    answer that visit or the owner is signed out.
  - **Known limit:** a server that stood still between checking the proof and writing can be later than that. The 24 hour look
    covers a day of it. So what unset promises is this: **who was taken off a list stays off it, unless a server finishes
    a write more than 24 hours after it was sent.** After that the ordinary visits, one a day at least, still take off anyone blocked, and anyone on the
    friends list who is no friend. A follower or someone chosen who was only taken off stays listed until taken off again.
  - A late lifting of the bar lets the person write to the inbox, where unset shows nothing of theirs. The next ordinary
    visit bars them again, within a day.
- **Chat:** a member's changes there take turns. A block waits for one under way and closes chat after it. If the database
  drops that turn's lock too, chat can stay open until the blocker next opens chat, which closes it for everyone they blocked.

In the records, unset leaves a `graph.answer` for them that is `denied` and says `until` when everything they asked is
answered, also what arrives later, because the asker's app sends a waiting request again on each visit. `until` is the time
of the unblock by unset's own clock, never a date the other person wrote. As a clock that is ahead dates a request later
than that, the answer names one in `requestId` too: the newest of those dated ahead, or else the waiting one. One without
an identity is named by its version (CID). If their server was away at the
unblock, the first request read with a date still ahead is taken for the old one, and named then. **Known limit:** when
that date has passed before anyone reads the request, it is shown as a new one. It lets nobody in by itself.

## Synchronization and operation

Relationship reads already synchronize a peer; inbox reads synchronize its writers. The API's [graph job](../../apps/api/docs/libs.md#graph-work) also reconciles authorized accounts without anyone opening either view. It visits two accounts at a time per copy of the API and checks that a saved grant exists before each visit, so a revoked grant cannot be used to keep synchronizing. A visit that fails is made again after 30 seconds, then after twice as long each time, up to an hour. A follower's server that does not answer fails no visit: it alone is asked again, on the same schedule.

Anyone can write to an inbox, from as many accounts as they like, so no number of writers may shut it. Each writer has their own share of a read: 200 notices and 256 KiB. A read names writers eight at a time, in the order of their last write, and stops after 8 seconds or 1,000 writers. A blocked or removed writer costs only their name. Of one writer, a read applies the five newest notices of each kind: older ones are history.

- **Opening Notifications** shows what one read found. When writers are left, `GET /me/inbox` answers a `cursor` and the page links to the next part. A host that takes over 5 seconds is passed over, and the answer then says `incomplete`: the page calls no request answered or withdrawn by it.
- **The graph job** goes on where its last run stopped, 30 seconds later, until every writer is read. It keeps the place in `app.graph_due`, so a restart goes on from there too. The place names no writer; a follower whose server did not answer is in it under a digest.
- **A writer who cannot be read**, who left more than their share, or whose notices cannot be applied, is never taken for one who left nothing. The job reads the inbox again within the hour, and nobody else's requests wait for it.

The member's lock is free while other people's hosts are read, also while those the member waits on are asked whether they accepted. Opening someone's profile reads what they left the same way, waits 3 seconds for their host at most, and takes the lock only to apply it to the member's records as they are by then. The steps a member takes themselves (follow, ask, answer, end, block, unblock) still call the other account's host under the lock, as does applying an ended follow.

**Known limit: 10,000 followers.** A member's follower list is read whole, and one of more than 10,000 is unavailable rather than cut short. For that member, "someone stopped following" notices then fail the inbox read they are in, a friend request when only followers may ask fails, and so does the repair of a block that stopped half-way. Following, removing a follower and blocking go on working. From 5,000 on, each read logs `graph.list_long` with the size in whole thousands and no account. When that line appears, plan reading these lists in parts.

Requests and the graph job share a per-account lock in PostgreSQL ([0026](../decisions/0026-long-work-holds-a-lease.md)). This serializes Unset replicas; it is not a transaction across PDS hosts, does not fence external applications, and does not guarantee exclusivity once the lock's connection is gone. Compatible apps must preserve idempotency and identity checks. Shutdown gives a visit under way five seconds; one that is cut off is made again.

New private delivery and public declaration permissions require renewed OAuth consent. Missing declaration-publication scope is tolerated for existing grants; such an account is not newly advertised until consent permits publication. Missing required delivery permissions produce an error rather than silently dropping withdrawal. Do not roll the job out without testing consent upgrade on the target host.

Remote convergence is eventual, not instantaneous. If Bob's PDS/app is offline or has no valid grant, Alice ends Bob's access to her content through unset at once, and through any other app once her local membership write succeeds; Bob's private view and grants update when his compatible app processes Alice's notice. Revocation cannot erase content already downloaded.

## Compatibility checks

The reusable [JSON fixtures](../../apps/api/src/modules/graph/fixtures/friendship-v1.json) cover matching acceptance, unrelated and unversioned notices, matching withdrawal, and delayed acceptance after ending. `bun run with:pds bun run check:relationships` runs crossed requests, repeated actions, a block during an acceptance, a replayed grant, a lifted block, a lost notice and the public lists through the API with two PDS of its own. The [domain tests](../../apps/api/src/modules/graph/graph.test.ts) additionally cover discovery outside Unset, duplicate retries, failed local writes, restarts, crossed requests, re-friending, blocking, and stale queued deliveries.

Run the focused tests with the repository's pinned Bun:

```sh
bun test apps/api/src/modules/graph/graph.test.ts apps/api/src/modules/graph/graph-visit.test.ts
bun test apps/api/src/libs/atproto/space-reader.test.ts apps/api/src/libs/atproto/pds/space-repo.test.ts apps/api/src/libs/atproto/oauth/scopes.test.ts
bun run --cwd packages/lexicons check
```

A second application should pass these rules using its own OAuth grant and the same NSIDs, then verify live discovery, outage recovery, and consent renewal against a spaces-capable PDS. Inbox writes and membership revocation are checked against a real PDS by the [spaces check](spaces.md#running-the-check).

## Scope and references

This keeps separate relationship records and content spaces. It does not introduce a per-pair shared space or host-level friendship policy. `sh.unset.space.chosen` still means the owner's arbitrary selected audience; it has not become a close-friends subset. The broader [profile proposal](profile.md) remains future design.

The [Atmosphere Groups model](https://www.atmospheregroups.org/spec/#the-model) is a reference for explicit ownership, declarations, and consent. This protocol does not claim its group handshake or policy is interchangeable with friendship. [Native spaces](https://atproto.com/guides/spaces) provide the transport and access primitives; friendship meaning and lifecycle rules live in this application contract.
