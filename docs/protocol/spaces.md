---
title: What Unset relies on atproto spaces for
description: Spaces as the only home of members' private data, the behaviour Unset depends on, and how it is checked.
params:
  doc_kind: explanation
---

# What Unset relies on atproto spaces for

Members' private data lives in [atproto spaces](https://atproto.com/guides/spaces) on their own PDS, and nowhere else. This page says what that covers, which space behaviour the API depends on, and how that behaviour is checked.

## The decision

Alex decided on 2026-12-08 (morning report, decision 13) that spaces have no fallback. Private data a member owns is never kept in Unset's Postgres, not even as a copy for when spaces fail. If a member's PDS cannot serve spaces, the features that need them answer "unavailable" or "unsupported" and fail closed. They never fall back to a public record or to a store Unset controls.

Postgres holds only what Unset itself decides or needs to run, such as sessions, grants, notification pointers and the AppView's index of public records. The graph job and the space reader cache nothing private between requests. A space credential is kept for one request, one viewer and one space.

Reads go straight to the member's PDS, and that stays the baseline. One pilot, after the refactor's bookmark work, may keep a private projection of the owner's bookmarks in Postgres, each row readable only by its owner. No other private data joins it without a recorded decision, and nothing waits for it.

## Spaces and membership

At launch, being a member needs a PDS that supports the space operations Unset uses. Browsing public pages stays open to everyone. There is no public-only membership and no other private store. Every sign-in asks the PDS for the member's private space, and is refused when the PDS doesn't know the call, when the permission is missing or when the PDS gives no answer; the member is told which of the three it was. A first profile is published only once the private space is there. A member whose PDS loses support keeps their profile, but can't sign in again, and so can't export or delete once their last sign-in is too old for it. They should be able to (until N33, [what changes](../current-status.md#rules-that-are-changing)).

## How the graph job learns of changes

The API's [graph job](../../apps/api/docs/libs.md#graph-work) reads a member's inbox only when that inbox changed. It doesn't re-read every member's PDS on a timer.

- **Registration.** Each time the owner's inbox is authorized (`authorizeSpaceSync`), the space reader registers `https://<web origin>` for that space's updates. The registration token names the day it ends and is an HMAC of that and the space under `SPACE_NOTIFY_KEY`, so no token is stored anywhere. It is the same all day and is taken for two to three days, longer than the daily sweep needs to register everyone again. It is not tied to the host it was given to: until it ends, whoever has it can have unset look at that space again, and nothing else. If the space host can't confirm the endpoint, the read goes ahead without the registration, with a new delegation token because a host takes each one once, and the member is queued again in 10 minutes to retry it.
- **Notifications.** The space host checks the endpoint with `com.atproto.space.confirmRegistration`, then sends `com.atproto.space.notifySpaceUpdate` for every write to the inbox. Web passes both calls to the API. When the token matches the space and has not ended, the API queues the owner in `app.graph_due`.
- **Limits.** A host sends each update once and does not repeat one that was refused, so unset puts a visit off instead of refusing the notice. After the token is checked, one inbox gets 5 visits at once and then one a minute, and all inboxes together 300 at once and 10 a second, counted in each API process. Past that the owner is queued for a visit in a minute, which answers for every notice until then. That visit can still wait its turn, or fail (see Retries). Web, which cannot check a token, lets one address send 600 at once and 50 a second and everyone together 30,000 at once and 500 a second (`spaceNotices`), apart from the agents' limit. Only past that is a notice lost, until the daily sweep.
- **Expiry.** A registration lasts as long as its credential. After it lapses, the next update arrives as `registrationExpired`. That queues the member too, and the visit it triggers registers again. One that comes with a token that has ended is refused, and the sweep registers the member instead.
- **Retries and sweeps.** A visit that fails, or whose delivery to someone else's inbox is still out, comes back with backoff. The wait after a failed visit goes from 30 seconds to an hour, and the member's own requests don't shorten it. A notification does: one member who waits is visited within a minute, but only one for each host and minute in each API process, because many members may be on a host that sends notifications and answers nothing else (`waiting-hosts.ts`). That count is kept in memory: several API processes each allow one, and a restart starts it again. The failures still count, so the next one without a notification waits as long as before. A visit that works after failures says the host is back, and everyone who waits for that host is then visited (of 500 at a time). Until a visit, whoever was taken off a list is refused by the space host itself. Someone whose friendship another app ended with a notice alone is still on the list, and still let in. A request that changes a relationship asks for a visit before it starts and takes that back once it is done, so a step that was cut off or could not be delivered is finished too. A sweep queues every member with a grant at each start and once a day, which registers new members and catches any missed notification. Without `SPACE_NOTIFY_KEY`, the sweep runs every 10 minutes instead.

## What lives in spaces

| Space                                             | Policy                                                              | Holds                                                                                                                                      |
| ------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `sh.unset.space.private`                          | `com.atproto.personalspace.policy`, the owner only                  | Private cards and pages, preferences, relationship records, blocks and mutes, bookmarks, the chat key copy, the fence of the page's writes |
| `sh.unset.space.followers`, `.friends`, `.chosen` | `com.atproto.memberspace.policy` with a member list the owner keeps | Cards for that audience, the fence of the page's writes                                                                                    |
| `sh.unset.space.inbox`                            | `memberspace.policy` with `publicWrite: true`                       | Requests and notices others leave, each in the writer's own repository                                                                     |
| `sh.unset.space.plugin`                           | `com.atproto.personalspace.policy`, the owner only                  | What one plugin stored for the member, one space for each plugin and author ([plugins](../plugins.md)).                                    |

A member has one space of each type, with the key `self`; a plugin's space has the key `<name>:<author DID>`. A private space made before it was given that key has a key of its own and stays the one in use: the API finds a space by its type and makes one only when there is none.

### A space's rules are read before each write

Another app the member gave access to can make one of these spaces before unset does, or change its policy later. So the
policy in the table is not taken for granted. `underOurRules` (`libs/atproto/pds/space-client.ts`) asks
`com.atproto.space.getSpace` before each write to a space unset did not just make. A field it doesn't know is ignored: a
change that cannot safely be ignored comes as a policy of another type (`@atproto/pds` 0.6.0, `space-policy/policy.js`).

**Wider than the table** is another type of policy (the owner's alone aside), `publicRead`, `publishMembers`,
`publishPolicy`, or `publicWrite` outside the inbox. Nothing is written yet then:

1. If others could read the space or its list, the member gets a security notice (`space_open`). If no such notice is there
   and none can be stored, unset changes nothing and writes nothing.
2. unset reads the policy once more, and leaves it alone if another app changed it since. Otherwise it takes back what is
   wider (`com.atproto.space.updateSpace`), keeps every limit it found, and reads the policy again.
   The list of people stays when the type does. A policy of another type has no such list, so it starts empty.
3. Only then does the write go on, and the member is told that the space is closed (`space_closed`). Otherwise the save
   fails, and nothing is stored there.

**Narrower than the table** stays as it is: an `allowedApps` list, the owner alone in a space with a list, or an inbox
nobody may write to. Writes go on. As it may keep out the people the space is for, the member is told (`space_limited`).
unset itself can't read a space with an `allowedApps` list for anyone, since it does not prove to a space host which app
it is.

A save that only takes away is never held up: it leaves less for others to read. That is one of deletes alone, or of deletes
and the page record when it only loses entries: every entry left is as it was and in the same order, and so is every other
field (`onlyLosesCards` in `shared/documents/page-commit.ts`). A save that also moves, changes or adds something waits.
Erasing the account sends only deletes.

**The private space can't be closed by unset today.** The permission set (`sh.unset.authSpaces`) lets unset make it, not
change it. An open private space takes nothing new until its policy is right again, and the member is told. They can still
delete what is in it. The host's
account pages (`@atproto/pds` 0.6.0) can remove an app but not change a space, so only an app with that permission, or
the host, can close it. Nobody is told when they do: unset then finds the space in order and saves again.

**What a member ends holds in an open private space too.** A block, the end of a friendship, a no and an unfollow first
take the person off the lists (and bar them from the inbox, for a block), which are spaces of their own. The records of it
come after that. An open private space takes none, so they wait, and the member is told that unset is still updating their
data server. The visits of the graph job write them once the space is closed, and only then is the other person told.

For members who write nothing, the graph job looks at their spaces on its first visit of each day. It looks at every space
of these five types. One that unset does not use, that others can read, and that holds a record of the member's other than
a fence is told of, and never changed: nobody can say whose it is.

**A plugin's space** is the owner's alone, like the private one, so the same holds before a value is stored there, and unset
can't close it today either. The daily look tells of each that others can read and that holds a value, and changes none.

What stays open:

- From another app's change to the next write or the next daily look. A member whose permission for unset has ended is not
  looked at until they sign in again.
- Between reading the policy and the write itself: no space write takes a condition on the policy. Nor does the update that
  closes a space: it replaces the whole policy. So limits another app sets between the last look and that update, two
  requests in a row, are replaced by the ones unset read. Nothing then says that they were there. The space is never left
  more open than the table says.
- **Somebody else's inbox.** A host tells a space's policy only to its owner, so a sender can't know whether an inbox can
  be read by others, and a request or an answer may go into one that can. The recipient's own next write there or daily look closes it.
- A credential the host gave out while a space was open works until it expires. What was read stays read, so what was in
  the space counts as public, and the notices say so.
- A friend whom another app ended by a notice alone stays on the friends list of whoever ended it, and can read there through
  other apps, until unset has read the notice with the friend's sign-in and then changed the list with the sign-in of whoever ended
  it. [0034](../decisions/0034-friendships-other-apps-can-read.md#how-long-an-ended-friendship-can-still-give-access) has the times.
- Someone another app put on a list. The daily visit takes anyone without an accepted friendship record off the friends'
  list. The lists of followers and of chosen people are themselves the record of who is on them, so a stranger there
  can't be told apart; the member sees them on those lists and can remove them.
- Fence records (`sh.unset.fence`) are written to an open space too, since they put the writes in order. One is empty, and its
  key is a [TID](https://atproto.com/specs/tid): it shows when something changed, and keys of one API process look alike.
  It never says what changed.
- The same notice about the same space comes at most once in 24 hours. One that says the opposite of the last always comes.

A community's spaces are not covered: their policy belongs to its admins ([communities](community.md#saving-a-tab)).

A picture is given to others only through a card they are shown, and read from the store that card is in: the public repo,
or the owner's private space ([0030](../decisions/0030-a-card-keeps-the-store-it-came-from.md)). A protected card's picture is never looked for in public.

Someone's first profile is published only once their private space is there: a server or a sign-in that cannot make it leaves them without a profile, and saving again goes on from there.

The protocol pages for [friendships](friendship.md), [profiles](profile.md), [bookmarks](bookmark.md) and [communities](community.md) explain how each feature uses these spaces.

## The behaviour Unset depends on

1. Only the owner can read the private space. Another account's read is refused.
2. A member space admits the accounts on its member list. Once the owner removes someone, their next credential is refused. A credential they already hold keeps working until it expires, so the reader asks for a new one for each request, and someone removed is refused on their next one. A run of the graph job over a member's own inbox counts as one request. What the member ended holds even before their server has the change ([0025](../decisions/0025-ended-access-holds-before-the-records-say-so.md)).
3. Anyone signed in can write to an inbox. The owner can list who wrote and read what they wrote, and nobody else can.
4. A record deleted from a space is gone for every reader.
5. A write to the owner's own space builds on the commit the owner read. `applyWrites` has no compare-and-swap, so on a community's tab two saves racing can both land (see [communities](community.md)). In the private space and the audiences' each batch that changes the page, its cards or their pictures also ends a fence record (`sh.unset.fence`), and the host refuses a batch whose fence is gone ([0024](../decisions/0024-a-fence-orders-writes-to-a-members-spaces.md)). That needs a batch to be refused whole when it deletes a record that is gone or creates one that is there.
6. A grant without a space scope reaches no space. `listSpaces` needs the type and authority named. What unset asks for is in
   [`scopes.ts`](../../apps/api/src/libs/atproto/oauth/scopes.ts), including a few grants for features still to come
   (`COMING_SPACE_SCOPES`), so that a member agrees once.
7. A space address is made once. A second `createSpace` for it answers `SpaceAlreadyExists`, so first writes at the same moment end up in one space. Without a key in the request, the PDS picks a new one each time.

Members' records are read and written with the official client, `@atproto/lex-space` ([the API's libraries](../../apps/api/docs/libs.md)). It checks that a record read from someone's space is the one its writer's host vouches for (a MAC on the answer), and one that fails is unavailable. The protocol gives a listing no such proof, so what a listing says rests on the writer's host.

Behaviours 1 to 4 and 7, and the refusal the fence needs, are checked against a real PDS by [`spaces.check.ts`](../../apps/api/src/libs/atproto/spaces.check.ts). It goes through the API's own adapters (`space-repo.ts`, `space-reader.ts`), so it tests what the code relies on, not the PDS in isolation. [`space-reader.check.ts`](../../apps/api/src/libs/atproto/space-reader.check.ts) checks the reader itself: whom each request asks the host for, the proof on a record, incomplete listings, and that every request the client makes passes the API's own fetch. Behaviours 5 and 6, and the adapters' error mapping, are covered by unit tests against a fake PDS (`space-repo.test.ts`, `space-reader.test.ts`, `scopes.test.ts`). The fake is modelled on `@atproto/pds` 0.6.0.

## Running the check

The check runs against any PDS with spaces and its PLC directory. In the [chat browser environment](../../deploy/environments/chatbrowser/compose.yaml), `bun run check:pds` runs it together with the other checks for that stack, such as the key copy's (see the [deployment guide](../../deploy/README.md#run-the-real-pds-check)). To run it against another PDS:

```sh
SPACES_PDS=http://localhost:2583 SPACES_PLC=http://localhost:2582 SPACES_HANDLE_DOMAIN=.test \
  SPACES_ADMIN_PASSWORD=... bun test ./apps/api/src/libs/atproto/spaces.check.ts ./apps/api/src/libs/atproto/space-reader.check.ts
```

[`space-fence.check.ts`](../../apps/api/src/libs/atproto/space-fence.check.ts) moves, edits, lays out and publishes a card while batches arrive late, twice or without an answer. [`space-grant.check.ts`](../../apps/api/src/libs/atproto/space-grant.check.ts) signs a member in through the PDS's own pages with our OAuth client, and shows what that grant may write, and that it is enough to delete everything the member left in other people's inboxes. [`space-access.check.ts`](../../apps/api/src/libs/atproto/space-access.check.ts) has a second app make or change a member's space, and shows that unset closes it before it saves there, or saves nothing. [`card-move.check.ts`](../../apps/api/src/wiring/card-move.check.ts) stops a card's move at each batch, and has another app change the card before each request, then lets the page job go on. The fence and move checks also need a Postgres (`PGHOST` and the rest), so all of these have their own command, `bun run check:fence`, and `check:pds` leaves them out. A PDS that takes sign-ups without an invitation needs `SPACES_OPEN_SIGN_UP=true` in place of the admin password.

[`page-turns.check.ts`](../../apps/api/src/wiring/page-turns.check.ts) puts one process to sleep between its last question about the page's lease and its write, lets a second one save, and wakes the first: the PDS must refuse the late write, and must take it when the write names no `swapCommit` and no fence. For a sign-in from before the fence, the second one must wait until the first is done. `bun run check:fence` runs these five and [`second-sign-in.check.ts`](../../apps/api/src/wiring/second-sign-in.check.ts); `bun run with:pds bun run check:fence` also starts the PDS and removes it.

[`access-removal.check.ts`](../../apps/api/src/wiring/access-removal.check.ts) needs no PDS of yours: `bun run check:removals` starts two in Docker, one for each of two members, with a stand-in for the PLC directory, and removes them. It needs a Postgres (`PGHOST` and the rest). Two copies of the API let a follower in and take them off at the same time, a PDS is stopped during an unfollow and a block, and a process is killed between its write to a member list and the check of it ([0025](../decisions/0025-ended-access-holds-before-the-records-say-so.md)). Each case is also shown without its protection. The last case shows that `space.deleteRecord` takes no condition; when it fails after a PDS update, a gap named in 0025 can be closed.

Each check creates throwaway accounts and fails, rather than skips, when the PDS cannot be reached. `access-removal.check.ts` passed against `@atproto/pds` 0.6.0 on 2026-12-22. On 2026-12-09 the others passed against `@atproto/pds` 0.6.4 with `@did-plc/server` from `@atproto/dev-env` 0.8.3. Run them again before taking a new PDS image.

## Risks we accept

- **Spaces are pre-1.0.** `@atproto/pds` 0.6 and `@atproto/space` 0.1 can change names or semantics. The check is the early warning. A change that breaks it blocks the PDS update until the adapters follow.
- **Another PDS may lack spaces.** Nobody can sign in with a PDS that has no spaces. If a member's PDS loses them, their public page stays, and private cards, friendships and the inbox stop working.
- **Moving PDS is unverified.** Nothing here yet shows that a member's spaces survive an account migration to another PDS. Until a check covers it, treat moving as losing the private graph. The roadmap's "move your PDS" depends on this being solved.
