# 0034. A friendship is a request and a response any app can read

Status: proposed. Date: 2026-12-23.

## Context

A friendship is made and ended through records two people leave in each other's inbox space. Today's records,
`sh.unset.graph.friendRequest` and `sh.unset.graph.notice`, have three weaknesses:

- **A lost notice needs the other person.** When the notice that says "accepted" is lost, with a data server that was
  moved for example, the asker's side is only put right by reading the other person's private record. That takes the
  other person's permission, which another app does not have.
- **There is one request record per pair.** It is written over, so nothing can point at exactly one request.
- **What unset keeps privately decides.** Another app would have to rebuild unset's own bookkeeping to know who is a
  friend.

Both the names and the meaning become a contract with other apps once they are published, and are hard to change then.
Nothing is published yet.

### What exists already

[0020](0020-core-uses-community-lexicons.md) asks for the protocol's and the community's lexicons first. Looked at on
23 December 2026:

| Candidate                                           | Maintained by                                  | Used by                                           | Last change      | Why it does not fit                                                                                                                                                                                                                                  |
| --------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `com.atproto.*`                                     | Bluesky, for the protocol                      | Every atproto app                                 | December 2026    | It has spaces and member lists, and nothing that says two people agreed. We use its `com.atproto.repo.strongRef` and `com.atproto.space.*` here.                                                                                                     |
| Lexicon Community, `community.lexicon.*`            | A seven-member steering committee, in the open | Several apps; the site lists no users per lexicon | 19 December 2026 | It covers apps, bookmarks, calendars, likes, places, payments, preferences, media and links. None is about two people. `community.lexicon.calendar.rsvp` has the shape we need, a strong reference and a status, but it means an answer to an event. |
| Standard.site, `site.standard.*`                    | The developers who build on it                 | Leaflet, pckt and Offprint by its own page        | 22 April 2026    | `site.standard.graph.subscription` and `recommend` point at publications and documents, not at people, and nobody answers them.                                                                                                                      |
| Bluesky, `app.bsky.graph.*`                         | Bluesky                                        | Bluesky and apps on its network                   | October 2026     | A follow needs no answer and is public. Two follows are not a friendship, and one app's lexicons are for add-ons only (0020).                                                                                                                        |
| Weaver, `sh.weaver.graph.follow` and `followAccept` | The Weaver project                             | Weaver; we found no other                         | December 2025    | The closest: a request, and an acceptance with a strong reference to it. But it is one app's, it has no refusal and no ending, and it is about following authors in public.                                                                          |
| Atmosphere Groups, `org.atgrp.*`                    | A working group; operated by Bluesky for now   | Group hosts; beta                                 | December 2026    | A group invites and a person joins. The group's host decides, and two people have no host between them. We use it for communities.                                                                                                                   |

None fits, so we define our own. If Lexicon Community takes up friendships, we would rather move to theirs.

## Decision

We will keep each friendship as two records, each in its writer's own repository inside the other person's inbox space
(`sh.unset.space.inbox`), where only that person reads them:

- **`sh.unset.friendship.request`**, by the asker, under a new key for each attempt. It holds the time and nothing else:
  who asks whom is where it lies. It is created once and never changed.
- **`sh.unset.friendship.response`**, under the request's key, with a strong reference to the request, a `status`
  (`accepted` or `declined`) and the time. The person asked accepts or declines. The asker withdraws, or ends the
  friendship, with a declined response that names their own request, and then deletes the request.

The rules:

- **One person's permission is enough to ask, to answer and to end.** Each side reads their own inbox and writes in their own
  repository. A lost acceptance is left again by whoever gave it. The one thing it is not enough for is an asker letting the
  other person in, see the next rules.
- **A refusal wins.** An acceptance is only created, never written over what is there, so a late retry cannot undo a no.
- **An acceptance names the very request that was sent**, by address and version. One of another version lets nobody in.
  A refusal counts by the address alone, because it only ever takes access away.
- **Missing is not ended.** Only a declined response ends a friendship. A record that is not there says nothing, because
  a repository can lose records when it moves.
- **An acceptance is looked at again before it gives access.** What unset noted earlier is not enough, because another app
  may have written a refusal since. While it cannot be read, nobody is let in. For the asker that takes the
  other person's sign-in, because the asker's own withdrawal would lie in the other inbox.
- **The records before them stay readable, and are not written in place of the new ones.** A request from before is still
  answered in the old form. A member who has not agreed to the new permissions is asked to sign in again before they ask
  or accept; until then nothing is sent and nobody is let in. A friendship of before is carried over on the two people's
  own visits, and holds throughout.
- **It is off until this record is accepted.** `PORTABLE_FRIENDSHIPS` in `apps/api/src/wiring/graph.ts` is `false`: the
  new records are neither written nor read, and today's are written as before.

### What other apps may rely on

- The two names, their fields, where the records lie, and that a response's key is its request's.
- Two people are friends while a request and an accepted response to exactly that request exist, and neither of them
  has declined it.
- An app that ends a friendship leaves the declined response **and** takes the person off the member list. The response alone
  can be seen late (below), and the list alone does not last where the response still accepts.
- An unknown `status` lets nobody in and ends nothing. New fields may be added; readers ignore what they do not know.

They may not rely on `sh.unset.graph.friend`, `answer` and `delivery`: those are unset's own private notes.

### How long an ended friendship can still give access

One that is ended in unset gives none from that moment, in unset. This is about a refusal that **another app** writes. It lies
in the other person's inbox, and only that person's sign-in may read it there. unset looks again:

| When                                                                                   | What it finds                                                             |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Their data server tells unset that their inbox changed                                 | The refusal, normally within seconds                                      |
| The other person opens their inbox, or the profile of whoever refused                  | The refusal, at once                                                      |
| The daily look at every member (every 10 minutes where data servers cannot tell unset) | The refusal, where no message came                                        |
| Before someone is let in, or is put back on a friends list                             | The refusal, of either person; while one cannot be read, nobody is put in |

What is found counts for both people in unset at once. The friends list of whoever refused follows on a visit to them, which is
asked for in the same moment and takes a minute or so. Until then the list still lets the other person read through other apps.

**So the longest is about 25 hours**: 24 until the daily look, and up to one more where an earlier visit failed and is waited
out. Word from their data server shortens that wait to a minute, or a little more where many members of one failing data server
wait. That holds while the person whose inbox it is has a working sign-in to unset, both data servers answer, and whoever refused
is signed in as well, because the list is changed with their sign-in.

**Without that sign-in there is no limit.** When the other person has signed out of unset, or never used it, unset cannot see the
refusal, and they stay on the friends list of whoever refused until they sign in again. The app that ends the friendship can
prevent it: it takes the person off the friends list in the same step. unset puts nobody back whose response it cannot read.

**The same holds for the earlier notice** (`sh.unset.graph.notice`, `friend-ended`), with these records on or off. Found by the
other person's visit, it ends the friendship for both in unset, and the list of whoever wrote it follows on their own visit.
Where their sign-in is gone or their data server is away, that stays noted and is done once they are back. A friendship made since
is another one, and stays. One gap is left: a notice unset had already taken in before it did this (24 December 2026) is not looked
at again. There, whoever ended it still sees the friend in unset, and ending it there takes them off.

### How long the records are kept, and who deletes them

- **A request** goes when it is withdrawn, when the friendship ends by the asker, and when the asker asks anew. A
  declined one lies there until then.
- **A response** stays, one for each attempt. A refusal has to outlast a late acceptance, and an acceptance is the
  friendship. It holds the request's address, which names both people, a status and a time.
- **When a member deletes their account with what unset saved**, both kinds they wrote are deleted from the inbox of
  everyone their records or lists still name. Their own data server empties each inbox of what they wrote in one call, which
  needs only the permission to delete these records and reads nothing.
  A record in the inbox of someone that no record or list of theirs names stays. unset itself leaves none like that, but
  the member's own records may be lost, or changed by another app. Finding it takes the permission to see which spaces the
  member wrote in (`read_self` on other people's inboxes), which a sign-in does not ask for today.
- **The permission to delete them has to stay in the sign-in for as long as members have such records**, also if the switch
  is turned off again. Without it these records stay where they are. The rest of the deletion goes on, and the member is told that some
  records had to stay.
- **When a person's own inbox space is deleted**, what others wrote for it stays in those writers' repositories until
  the writers delete it.

They are left out of a member's data export for now, as today's requests and notices are, for the same reason: they lie
in the other person's space.

## Open points

To be decided with this record, before the lexicons are published. Each has our recommendation.

1. **Two requests that crossed under the same key.** A response has its request's key, and one person's responses to both
   requests lie in the same place. Keys are made from the time, so two alike are very unlikely, but whoever was asked can read the key
   and choose the same one. The second response then finds the place taken. An acceptance is not written, so nobody is let in (unset reads the
   response that is there with the asker's sign-in, and waits while it cannot); a refusal is
   written over the other, also over a refusal of the first. _Recommendation:_ keep the request's key, and make two rules, as
   unset does: readers compare the address and not only the key, and a response about the other request of the same key means
   that it is not known what was said to this one, so nobody is let in by it. Still open is what happens to two who are friends
   already, where the replaced response had ended it: today they stay friends. A key made from the address would rule it out, but a person looking at the records
   could no longer see which belong together.
2. **How long a refusal is kept.** The other person may be away for months, and a refusal they never read is a friendship
   that goes on for them. _Recommendation:_ no time limit: it stays until its writer deletes their account. It is one
   small record for each attempt, and only the two of them can read it. unset reads up to 200 records of one person in one inbox, and where there are more it reads none of theirs, so before anyone gets near that number the older refusals have to be tidied
   up, never the one for the latest request.
3. **Whether a missing record keeps the consent.** For someone who is a friend already, a missing record ends nothing. An
   app that sees the pair for the first time cannot tell a lost record from one that never was. _Recommendation:_ both
   records have to be there to let someone in, and only a refusal takes them out again. In between, the member list says
   who has access, and only its owner changes it.

4. **An ended friendship whose other person is not signed in.** See "How long an ended friendship can still give access": about
   25 hours at most with their sign-in, and no limit without. Three ways: accept it, and ask other apps to change the list too;
   ask each member for permission to read what they themselves left in other people's inboxes (`read_self`), so that their own
   daily look finds it and the limit holds for everyone; or take a friend off the list after some days in which the response could
   not be read, which also hits friends who only signed out. _Recommendation:_ the second, together with the two permissions
   members have to agree to anyway. Until then the first.

   The same permission settles a second question. An asker lets the other person in only once their own possible withdrawal can be
   read, and that lies in the other inbox. So with someone who does not use unset, or has signed out, the asker's side stays
   "waiting" although the other accepted. Letting them in unread would give access after a withdrawal. With `read_self` the asker
   reads it alone.

## Exceptions

None expected. A third kind of answer needs its own record, because other apps would have to understand it.

## Consequences

- Every member has to agree to two more permissions before they can ask or accept once this is on. The sign-in work asks for them.
- Reading one writer's inbox takes two more calls, made beside the two there are.
- Two forms are read until the old one is retired, which is a later decision.
- Publishing the two lexicons is a step by hand, with a DNS record of its own (`_lexicon.friendship.unset.sh`). They are not
  to be published before this record is accepted.
- Where two requests crossed and both were accepted under the old records, neither side can tell who asked, so that
  friendship stays on the old records.

## Alternatives considered

- **Keep today's records and read the other person's private record when a notice is lost.** It works between two members
  of unset and for nobody else.
- **One record per person, "this is my friend", and a friendship where both exist.** Simple, but a request then looks
  like a friendship that was not answered, a refusal cannot be said, and asking again cannot be told from the first time.
- **Reuse Weaver's or the calendar's records.** They would say something else than they mean to the apps that know them.
- **Public records.** Who is friends with whom would be open to everyone. A member can still choose to publish that.

## Revisit when

Lexicon Community takes up friendships, or another app wants to use these records and misses something.

## Sources

- [Lexicon](https://atproto.com/specs/lexicon) and the [Lexicon style guide](https://atproto.com/guides/lexinomicon).
- [Lexicon Community](https://lexicon.community/) and its
  [schemas](https://tangled.org/lexicon.community/lexicons), read at `c528255`.
- [Standard.site](https://standard.site/) and its [schemas](https://tangled.org/standard.site/lexicons), read at
  `549453e`.
- [Bluesky's lexicons](https://github.com/bluesky-social/atproto).
- [Weaver's graph lexicons](https://tangled.org/nonbinary.computer/weaver/tree/main/lexicons/graph), read at `d12447d`.
- [Atmosphere Groups](https://www.atmospheregroups.org/spec/), the copy of 1 December 2026.
- [Portable friendships](../protocol/friendship.md): how unset uses the records.
