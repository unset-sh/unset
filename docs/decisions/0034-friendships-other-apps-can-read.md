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

- **One person's permission is enough for their part.** Each side reads their own inbox and writes in their own
  repository. A lost acceptance is left again by whoever gave it.
- **A refusal wins.** An acceptance is only created, never written over what is there, so a late retry cannot undo a no.
- **Missing is not ended.** Only a declined response ends a friendship. A record that is not there says nothing, because
  a repository can lose records when it moves.
- **The records before them stay readable.** A member who has not agreed to the new permissions goes on writing the old
  ones, and both forms are read. A friendship of before is carried over on the two people's own visits, and holds
  throughout.
- **It is off until this record is accepted.** `PORTABLE_FRIENDSHIPS` in `apps/api/src/wiring/graph.ts` is `false`: the
  new records are neither written nor read, and today's are written as before.

### What other apps may rely on

- The two names, their fields, where the records lie, and that a response's key is its request's.
- Two people are friends while a request and an accepted response to exactly that request exist, and neither of them
  has declined it.
- An unknown `status` lets nobody in and ends nothing. New fields may be added; readers ignore what they do not know.

They may not rely on `sh.unset.graph.friend`, `answer` and `delivery`: those are unset's own private notes. An app that
ends a friendship leaves a declined response; taking someone off a member list alone does not last.

### How long the records are kept, and who deletes them

- **A request** goes when it is withdrawn, when the friendship ends by the asker, and when the asker asks anew. A
  declined one lies there until then.
- **A response** stays, one for each attempt. A refusal has to outlast a late acceptance, and an acceptance is the
  friendship. It holds the request's address, which names both people, a status and a time.
- **When a member deletes their account with what unset saved**, both kinds they wrote are deleted from the inbox of
  everyone their records or lists still name. Their own data server empties each inbox of what they wrote in one call, which
  needs only the permission to delete these records and reads nothing.
- **When a person's own inbox space is deleted**, what others wrote for it stays in those writers' repositories until
  the writers delete it.

They are left out of a member's data export for now, as today's requests and notices are, for the same reason: they lie
in the other person's space.

## Exceptions

None expected. A third kind of answer needs its own record, because other apps would have to understand it.

## Consequences

- Every member has to agree to two more permissions before their records are written. The sign-in work asks for them.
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
