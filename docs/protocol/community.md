---
title: Communities
description: Who owns a community, its pages and its pictures, and how members and admins change them.
params:
  doc_kind: reference
---

# Communities

A community is its own AT Protocol account. Its members are the member list of one space that account holds, its roles are records in that space, and its pages, cards and pictures are records the account writes. This page is the contract the community screens and plugins build on. The [source Lexicons](../../lexicons/sh/unset/community/) define exact validation; the rules for roles and deletion are in `apps/api/src/domains/community`.

## Who is who

| Part            | Who                                                        | What it decides                                                               |
| --------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Identity        | The community's DID, on unset's community PDS              | Its address and handle. The founder holds a rotation key, so they can move it |
| Content owner   | The community's DID                                        | Every page, card and picture is the community's, whoever edited it            |
| Repository      | The community's repo                                       | Public pages, their cards and pictures                                        |
| Space authority | The community's DID, space `sh.unset.space.community/main` | Who reads members-only records: the PDS admits only the member list           |
| Editor          | The signed-in member who asks                              | Nothing by themself: unset checks their role, then writes as the community    |

unset holds the community account's session (a throwaway password traded for a session on a sealed PDS that answers only protocol traffic from outside), so no member, not even the founder, writes to it directly. An editor's DID is never the author of a community record. `assignedBy` on a role is a note, not proof.

## Records

| Record                            | Where                                  | Meaning                                                                     |
| --------------------------------- | -------------------------------------- | --------------------------------------------------------------------------- |
| `community.declaration/self`      | Community repo (public)                | Marks the account as a community; names its member space; version 1         |
| `actor.profile/self`              | Community repo (public)                | The header: name, description, avatar, banner                               |
| `actor.page/<key>`                | Repo: public. Member space: members    | `self` is the Overview; any other key is a named page (`title`, `position`) |
| `card/<tid>`, `embed.image/<tid>` | The same store as the page naming them | Cards and pictures, as on a person's page                                   |
| `community.role/<member DID>`     | Member space                           | `owner`, `admin` or `moderator`; no record is a plain member                |

All names have the `sh.unset.` prefix. A page names cards only in its own store: a members page never shows a public card by reference, it holds its own copy. A person's account never has more than its main page; only a community's pages beyond `self` are shown.

## Roles

Owner, then admin, then moderator, then member; each holds what the ones after it hold. Being on the space's member list is membership; a role record for someone not on the list counts for nothing.

- A moderator admits and removes members. Giving a role takes an admin; giving admin takes the owner.
- One gives only roles below one's own, to members below oneself.
- Anyone may step down or leave, except the owner.
- There is one owner. Ownership moves only by transfer with the founder's rotation key, so a community can never lose its last owner and the person who can recover the account is the one who holds it.

unset keeps a copy of the role records in OpenFGA (`packages/authz/model/communities.fga`) to gate its own routes. The records win: every change reads the member list fresh, so the copy can only refuse.

## Saving at the same time

Two admins editing at once must not overwrite each other.

- **Public pages** are saved with `com.atproto.repo.applyWrites` and the `swapCommit` the editor loaded. The PDS refuses a save on an old commit (`InvalidSwap`); the editor reloads and keeps their draft.
- **Members-only records** have no swap: `com.atproto.space.putRecord` ignores `swapRecord` on the pinned PDS. Because unset is the only writer of a community account, it serialises them itself: each save takes the community's advisory lock (`adapters/postgres/lock.ts`), compares the stored record's CID with the one the editor loaded, and writes only when they match. A mismatch is the same conflict as `InvalidSwap`.
- A save that touches both stores takes the lock first and writes the repo with its swap inside it.

## Pictures for members

A members-only picture is an `embed.image` record and its file in the member space. A member's browser asks unset for it; unset reads it **as that member**: their PDS issues a delegation token, the community's PDS trades it for a space credential only if they are on the member list, and the record and file are read with that credential (`adapters/atproto/space-reader.ts`). The community account's session is never used to read for a viewer, so a removed member is refused by the host, not by unset. Public pictures are read from the repo as today.

## Taking off and deleting

Taking a card off a page edits only that page. The card and its pictures stay, since other pages may name them. Deleting is a separate action, offered only for cards no page in the same store names after the edit (`unnamedCards`). A page that cannot be read could name anything, so then nothing is deleted. Deleting a page never deletes its cards.

## Membership over time

| Event           | What changes                                                                                                                            |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Invitation      | A moderator or above admits the person: `putMembers` read only                                                                          |
| Request to join | The person writes a request; a moderator or above admits them or not                                                                    |
| Leaving         | `removeMembers` for them, then their role record is deleted. The owner must transfer first                                              |
| Removal         | The same, by someone above them. Access ends at once: the host refuses new credentials, and unset holds a credential at most 10 seconds |
| Moderation      | Removal, and later bans and takedowns through the moderation service                                                                    |
| Revoked access  | Copies a member already saw are not withdrawn; nothing else they can reach afterwards                                                   |
| Save conflict   | See above: the second save is refused and the editor reloads                                                                            |

Invitations and requests need their own records and are not specified here yet.

## Where community accounts live

On staging, community accounts are made on the staging PDS with an invite code the API holds (`COMMUNITY_INVITE_CODE`); the API never holds the PDS admin password. Each account's password is random and kept sealed in `app.community_account`. Before production they move to a dedicated community PDS that answers only protocol traffic from outside.

## Pinned host

Checked 2026-12-07 against `ghcr.io/bluesky-social/pds@sha256:56a265473c54…` (`@atproto/pds` 0.6.0, `@atproto/space` 0.1.0), the image staging runs, with throwaway accounts on a local PDS of that image:

1. The community account creates `sh.unset.space.community/main` with `com.atproto.memberspace.policy`.
2. It admits a member read-only and writes a role record and a picture (record and file) in the space.
3. The member, with only their own session, gets a credential and reads the role record and the picture file.
4. A non-member is refused a credential (`SpaceNotFound`, which does not say the space exists).
5. Two saves of the public page on the same `swapCommit`: the first lands, the second is `InvalidSwap`.
6. A stale `swapRecord` on a space `putRecord` is ignored and the write lands, hence the lock above.
7. After `removeMembers`, the removed member is refused a new credential.

A PDS image change repeats this check before it reaches staging.
