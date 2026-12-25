---
title: Communities
description: Communities are Atmosphere Groups; unset is an app of theirs, and its group host runs them.
params:
  doc_kind: reference
---

# Communities

A community on unset is an [Atmosphere Group](https://www.atmospheregroups.org/spec/) (spec beta, commit `6bb0f3a`,
1 December 2026). unset uses the standard's records and methods (`org.atgrp.*`) for everything the standard covers,
runs the reference group host ([bluesky-social/group-host](https://github.com/bluesky-social/group-host), Apache-2.0
or MIT) as the host of its communities, and keeps lexicons of its own (`sh.unset.*`) only for what the standard leaves
to apps: a community's pages and cards. Alex decided this on 2026-12-07; it replaces the community account, member
space and role records unset first drew up.

## Who is who

| Part       | Who                                                      | What it decides                                                                                |
| ---------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Identity   | The group's `did:plc`, made by the group host            | Its address and handle. The host holds the rotation key; stewards may add recovery keys        |
| Group host | group-host, run by unset beside its PDS                  | It is the group's PDS, the authority of its spaces, and its OAuth server. It checks each write |
| Roles      | `org.atgrp.role` and `org.atgrp.membership` in `members` | Who may do what. Roles add up; `canAssign` limits whom one may assign or put out               |
| A member   | Their own account on their own PDS                       | Their confirmation and anything they write in the group's spaces stays in their own repo       |
| unset      | An app: a client of the host and of each member's PDS    | Nothing by itself. It acts as the person, or as the group through a grant a member approved    |

unset holds no group's password or keys. To write as a group it holds an OAuth grant the group host issued when a
member approved unset for that group; the host checks that member's roles at every write, under the group's write
lock, and ends the grant when they leave or are put out; unset ends its own copy when they leave. unset.sh keeps no copy
of the roles. The host is not believed about who a group is: its DID document and handle are checked as anyone's are
(`apps/api/docs/libs.md`, "Whether a community is the host's").

## Records

The standard's, all in the group's spaces or repo: `org.atgrp.declaration` (public repo, empty, while `meta` is
public), `org.atgrp.about` and `org.atgrp.config` (`meta`), `org.atgrp.role`, `org.atgrp.membership`,
`org.atgrp.rule` and `org.atgrp.labeler` (`members`), `org.atgrp.confirmation` (the member's own repo in `members`),
and `org.atgrp.invite` (the group's repo in the invitee's `org.atgrp.inbox`).

unset's own, only for pages: a community has three pages, its Public, Members and Admins tabs, each the group's own
`sh.unset.actor.page/self` and `sh.unset.card` records (card URIs `at://<group>/sh.unset.card/<rkey>`) in a space of
type `sh.unset.community` under the group: skey `public`, whose `org.atgrp.policy` is `publicRead`; skey `members`;
and skey `admins`. Tabs nest by role: one ordered list of roles, lowest first (`member`, `admin`, in
`apps/api/src/modules/communities/tabs.ts`), names the lowest role that reads each tab, and every role above it reads
it too, so a new role such as a moderator is one entry there. Each space is made with `createSpace` on its first save,
under a policy built from that list that also gives the editing role (`admin`) its write permissions there. Only records the group itself wrote there count.

## Joining, leaving and moderating

- Founding: unset calls the host's `provisionGroup` for the signed-in person (unset's client is in the host's
  `PROVISIONING_CLIENTS`), which makes the group with them as founder and admin and signs unset in to it at once.
  Then unset ends the host-level founder status its admission gave (`removeFounder`, as one of the host's
  `HOST_ADMINS`), so a member starts groups through unset; the group and their admin role stay. A job ends it later when
  the host did not answer. As an operator unset is shown no more of a closed community than any stranger.
- Joining: `org.atgrp.config.joinPolicy` is `open`, `approval` or `invite`. The founder picks one on the founding
  form (open unless they choose), and `provisionGroup` writes it. An admin changes it on the community's settings page
  (`PATCH /communities/:actor`): unset writes the config record in the meta space as the group, with a token from
  `getGroupAuth` for the meta space, which the host gives only to roles that may write it. A person asks with
  `org.atgrp.requestJoin`, signed for by their own PDS. unset does not write their `org.atgrp.confirmation` yet; membership does not depend
  on it. Admins see and turn down requests with `listJoinRequests` and `denyJoinRequest`, and
  let someone in by writing their membership.
- Asking to join: a community that approves members keeps a join form, `sh.unset.community.joinForm/self` in its
  Public space (anyone reads it): up to 10 rules and 5 questions. Admins save it on the settings page as the group; a
  Public space whose policy does not give that write refuses it ([Saving a tab](#saving-a-tab)). Someone
  who asks to join is told to try again while the host does not say how the community lets people in, so its questions
  are never skipped. The community page offers Join only when the host says the community is open, and the settings
  page shows no choice of how people join while the host does not say, so none is saved by accident. The host says it only to those who may read the meta space, so nobody asks through unset to join a
  community that keeps its meta space to members. The request form at `/communities/<handle>/join` shows the rules and asks the questions; the
  request names the community and the questions that page showed: if the handle leads to another community by then, or the
  form asks other questions, nothing is sent and the answers stay on the page. The
  answers go in `requestJoin`'s `message`, each question on its line with the answer below, which the host keeps
  private to the asker and those who admit, and admins see it beside each request. AG's own `org.atgrp.rule` sits in
  the members space, which people asking to join cannot read, so it is not used for this.
- Inviting: an `org.atgrp.invite` the group writes in the invitee's inbox, which unset makes for its members at their
  PDS; it admits them whatever the policy when they call `requestJoin` with it.
- Leaving and removal: `org.atgrp.leaveGroup`, or deleting the membership as the group; the host revokes credentials
  and grants. The last role holding `group.configure` cannot go (`LastConfigurer`).
- Moderation: labels (`com.atproto.label.record`) beside what they mark, and `org.atgrp.mod.*` reports, appeals and the
  queue.

## Reading

A member's credential for a group space comes from their own delegation token, as for any space
(`libs/atproto/space-reader.ts`); the host answers `SpaceNotFound` to anyone else. A visitor reads only the public
repo and a public `meta`.

A picture on a tab is served from unset's own origin, through the image route (`/images/<group DID>/<rkey>/<cid>` on
web, `GET /users/:actor/images/...` on the API), for a DID that is not a member's. The API finds the group's image record
in the tab's space by its URI and has the host serve its file (`org.atgrp.internal.getSpaceBlob`,
`libs/atproto/group-host/tab-images.ts`), trying each tab widest first: Public as unset, for anyone; Members, then
Admins, with service auth the viewer's PDS signs, so the host decides, and web lets no cache keep the answer. A card on one tab may show a picture kept on a wider one, which every reader of that tab can also read.
The picture is given only when a card on a tab the viewer reads shows it to them, asked before its file is fetched and
again before it is given, or when their roles write the tab it is
on as the group ([0030](../decisions/0030-a-card-keeps-the-store-it-came-from.md)).

A tab and its editor open by their own permissions. A member whose sign-in does not cover `getSpaceBlob` sees the tab
with placeholders: the picture's own request is answered `scope_missing`, only once the host has twice let them read the
tab and a card or their role gives them the picture. Everyone else is told `not_found`, as for a picture that is not
there. An `<img>` cannot read that answer, so the page asks again for a picture that failed, for three at most, and shows
one notice to sign in again (`apps/web/src/lib/image-library/pictures-sign-in.ts`).

## Saving at the same time

The group host makes each group's writes one at a time and checks each against the roles as they stand. The public repo
honours `swapRecord` and `swapCommit`, so a page saved over a version someone else changed is refused (`InvalidSwap`)
and the editor reloads. Space writes take no swap, and the host has no other condition a write can name.

unset therefore makes the saves of a tab one after another, across its processes, and reads the tab at the start of each.
Of two admins who change the same card, the second is told so, nothing of it is written, and their words stay in the
editor. Another app does not take part in that turn. What it writes between unset's read and unset's write is
overwritten, and nobody is told:

- a card both changed keeps the later text;
- a card the other app added is still there, but the page unset writes no longer lists it;
- the same holds the other way round, for what unset wrote and the other app did not read.

## Running the host

Staging runs group-host's image, pinned by digest, as two containers (host and console) behind the proxy. Like the PDS,
it lives on the `.ac` domain: `groups.staging.unset.ac`, service DID `did:web:groups.staging.unset.ac`, with groups'
handles under `.c.staging.unset.name` (`.c.unset.name` in production), beside members' handles on `.name`. Its console is where a member approves unset to act as a group. The settings unset
relies on: `PROVISIONING_CLIENTS` (unset's OAuth client id), `PLC_URL` (on staging, its own PLC directory behind a fall-through to `plc.directory`, so groups' DIDs stay out of the public one; the PDS keeps the public directory), and `INVITE_REQUIRED` left on,
with unset's members becoming founders through `FOUNDER_ISSUERS` (unset's DID).

## Running the check

`bun run check:communities` runs [`community-rights.check.ts`](../../apps/api/src/wiring/community-rights.check.ts)
against the group host image staging pins, which it starts in Docker and removes, with the Postgres that `PGHOST` and
`PGPORT` name. It changes roles, policies and requests the way another app would while unset's own routes are in use, and
pauses the host. It fails, rather than skips, without either.

## Not yet verified

That a member's grant from a real sign-in covers these calls, and that another app reads the
policies unset changes as unset does: `check:communities` signs for its members itself.

That our PDS image lets members make an `org.atgrp.inbox`, and that its `getServiceAuth` honours the `rpc:` scopes
above for the host's `org.atgrp.*` methods.

## Status (2026-12-08)

Done: this contract, and a local proof against group-host 0.13.0 with our PDS image and PLC. In that proof a group was
founded by service auth, a request to join was made, listed and admitted through a group token, the roster was read, an
outsider was refused, and demoting the last admin was refused (`LastConfigurer`). The host needs a plain `SERVICE_DID`:
a `did:web` with an encoded port is refused by our PDS's `getServiceAuth`. The earlier community records
(`sh.unset.community.*`) are gone, none ever published; that name is now only the tabs' space type.

Since then: founding works on staging (unset's OAuth client calls `provisionGroup` with DPoP as a confidential client;
the host's nonce challenge is a 401 it answers once). Members found communities from `/communities/new` (unset's service DID signs their admission, and its grant
on the group is kept per group and member), and a community's page is `/communities/<handle>`, where `/@<handle>` also
leads. That page shows what the host shows anyone who is not a member: unset asks `org.atgrp.internal.getGroup` as
itself, so a community whose meta space is public shows its name and description, and one whose meta is members-only
shows only its handle.

Members join and leave from the community's page, and `/communities` lists theirs, up to a thousand, and says so when
there are more. Each of those calls is the member's own: their PDS signs service auth for that one method
(`getActorGroups`, `getGroup`, `listMembers`, `requestJoin`, `leaveGroup`, `cancelJoinRequest`, `denyJoinRequest`), sent
straight to the host, which needs no `atproto-proxy` for it; the member's grant asks for those `rpc:` scopes, so a
member signed in earlier signs in again once. Communities are founded open to anyone who asks to join. In one that
approves members, an admin sees the requests waiting (`getGroup` gives them to a role that may `admit`), turns one down
with `denyJoinRequest`, and lets one in by writing their `org.atgrp.membership` (role `member`) in the members space as
the group, with a group token; the host has no approve method. A member sees the member list, as the host lets members
read the members space, a hundred to a page with a link to the next, and an invite link, which is the page's own
address. Whether someone is an admin comes from their own standing (`getGroup` as them), never from where they come in
that list. The host gives the newest hundred requests waiting with `getGroup`; with a hundred there, the page says older
ones may come up as these are answered. Reading further needs `org.atgrp.listJoinRequests`, which the member's grant
does not ask for. The founding form shows the whole handle as it is typed, with the host's handle domain (`GET
/communities/handle-domain`, from its `describeServer`).

When a request waits on an admin, unset tells each member who holds its grant on the group and whom the host still lets
admit (`getGroup` as them), one inbox entry per community a day (`community_join_request`). Letting someone in tells
them (`community_accepted`). Both name the community by the handle it had then and open its page by its DID, as a handle can become another's. Admins who never approved unset
for the group are not told yet.

A community's Activity tab (`?tab=activity`, `GET /communities/:actor/activity`) shows members what happened, newest
first, fifty at a time: who joined, from the `org.atgrp.membership` records in its members space (read as the member
with `listSpaceRecords`, so only those the host lets read it see it; the newest five thousand), and, to whoever may admit,
the newest hundred requests waiting. When there are or may be older ones, the answer says `limited` and the page says so.
Nothing is stored for it: the group host's own records are the history. Turned-down requests and people who left are
not shown, because the host keeps no record of them; keeping one needs an admin-only space and a lexicon of our own.

A community's page shows its Public tab to anyone, its Members tab (`?tab=members`) to members and its Admins tab
(`?tab=admins`) to admins: `GET /me/communities/<actor>` answers `tabs`, the tabs the caller's roles read. unset reads
them from the host's space index (`org.atgrp.internal.listSpaceRecords`): Public as itself, which a `publicRead` policy
lets any signed-in caller do, and the others as the member, with service auth their PDS signs, so the host decides. The page is
asked for by its URI and the cards are listed, a hundred a call: the host takes one URI a call, so asking for each card
would be a call for each. A tab whose space was never made is empty.

Admins save a tab through `PATCH /communities/<actor>/tabs/<tab>/documents`, which takes what a member's own page
save takes. unset asks `org.atgrp.internal.getGroupAuth` with the admin's service auth and a DPoP proof from a key made
for that one token, and writes as the group with the 15-minute token the host answers, scoped to what the admin's roles
may write there. The first save makes the space, under a policy that gives `admin` the page and card writes there, and
gives read to each role that reads the tab; a fresh token then holds those writes. A member the host gives no write there is
`forbidden`. Reads for the editor come from the space index, as the admin. The tab's picture records are listed for the
picture chooser, and once in a save, when it first needs them: to find a new picture's file among them, or a picture a
card names and did not have before. One save of a tab runs at a time, under a
lock named by the group and the tab: the host takes no swap, so each save reads the tab after the one before it is
written, and two admins' new cards both stay on its page. The lock stays held while its process sleeps, so a late write
never goes over a newer save ([0026](../decisions/0026-long-work-holds-a-lease.md)). A save asks whether it still holds it
as each write leaves for the host (a picture, the space and the cards), also when the write is sent again with
a new nonce. So one that lost it with its connection writes nothing more and reports its cards as unsaved. Only a write already sent can still land.

A picture on a tab starts as the admin's own upload (`POST /me/images`: stripped on the device, re-encoded to WebP by the
image worker and scanned), then goes to the host as the group with `com.atproto.repo.uploadBlob`, and an
`sh.unset.embed.image` record in the tab's space holds it. The host keeps a blob only while a record references it and
sweeps uploads no record took within a day, so unset deletes no community files itself. The host's limit of 1000
uploads a day per group, and its size limit, come back as `image_limit`.

### Saving a tab

A community's admins may change who reads or writes a tab with any app that manages groups, and unset never changes that
back: it writes a tab's policy once, when it makes the space (`libs/atproto/group-host/tab-policy.ts`). The host's
`com.atproto.space.updateSpace` replaces the whole policy and takes no version, so a later write by unset could undo a
change an admin had just made. When the host refuses a save under the policy as it is, the save is refused. That includes
a space unset made before tabs held pictures or a join form: an admin adds those writes with an app that manages groups.

### When the host answers late, short or not at all

One answer to a member has ten seconds, their PDS's signature and every page of a list included; after that it is
`host_unreachable`. A list that is missing, holds an entry unset cannot read, repeats a cursor or holds one that is no text
is a failure, never the end of the list or a shorter one. The host's `NotFound` means a tab whose space was never made only
as the first answer of a read; later it means that the space went meanwhile, and fails the read. Read as the end,
it would show a tab without some of its cards, and save the page over without them
(`libs/atproto/group-host/space-index.ts`). The activity is refused whole when the host does not say who is asking to
join.

On the community's page, an admin sees "Edit page" (`?edit`), which opens the same card editor as a member's own page
(`apps/web/src/lib/page-editor/`, target `communityTarget`): every kind of card, pictures included, with layout, sizes and
styles, saved to the tab's `?/save` action. The tab is the audience, so cards have no audience of their own. A level another
app wrote on a tab's page or on one of its cards still counts, as the lexicon asks: unless it is `public`, readers are not
shown that page or card, and only the editor lists it (`libs/atproto/group-host/tabs.ts`). Each editor belongs
to one community and one tab: going to another, once the warning about unsaved changes is accepted, opens a new editor
without the words left behind. Every save names its tab, the Public one too. One that names none, or a tab there is not,
is refused rather than taken for the Public tab, though a visit with such an address still shows that tab. The editor
needs JavaScript and says so without it.

The editor's picture chooser offers the admin's own pictures and the tab's (`GET
/communities/<actor>/tabs/<tab>/pictures`, the image records in its space, for an admin the host lets write there). One
of the tab's is uploaded again as a new draft, so a picture moves between tabs only as a copy the admin chose.

The avatar is changed on the community's settings page, cropped as a member's own is. The admin's picture draft is
uploaded as the group, and the about record (`org.atgrp.about`) in the meta space holds it, written with the admin's
as-group token (`PUT` and `DELETE /communities/<actor>/avatar`). The settings page reads the avatar with the record's CID
(`GET` on the same address), and a change names it: when another admin, or another app, changed the record since, nothing
is written and the page shows the community as it is now. The host takes no swap here either, so a change reads the
record and writes it inside one turn, under a lock named by the group. The rest of the record is written back as it was
read. The avatar is served from unset's origin like a member's
(`/avatars/<group DID>`): the CID getGroup gives, read from the meta space with `getSpaceBlob` as unset, so only while
the meta space is one anyone may read.

An admin approves someone who asked to join (`PUT /communities/<actor>/members/<did>`). To do: invitations and the
background.
