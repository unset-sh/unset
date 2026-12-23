# 0030. A card keeps the store it came from

Status: proposed. Date: 2026-12-22.

## Context

A member's cards live in several stores: the public repo, their private space and a space for each audience. A
community's cards live in a space for each tab. Every store has its own readers, and the same record key can exist in
more than one. A picture is asked for by its address alone, so the answer has to decide again who may have it and where
to look. Members' pictures were looked up in the public repo first, whichever card showed them. A community's picture was
given to anyone who could read its tab, also when no card there showed it to them.

## Decision

- **A picture is given only through a card.** We will answer a picture's address only with a card its asker is shown, on
  the page as it is when asked, that names this record at this version. Who may have it is asked again once the file is
  here, before it is given. For a member's picture that second look sees every change made through unset. For a
  community's it reads the tabs again, so it sees any change the group host has. How long a change made in another app
  can go unseen is under Consequences. For a community's picture the card may be on any tab its asker reads.
- **From that card's store and no other.** We will read a member's picture where the card is: a public card's in the
  public repo, any other in the owner's private space. When it is not there, it is missing. We never look in the public
  repo for what a protected card names. A community card may name a picture kept on another tab, and then its asker must
  be let into both by the group host.
- **Missing is not the same as unread.** A store that does not answer gives 503. Only someone who may have the picture is
  told so: who may have it is decided first, and again before an outage is said. A community tab that cannot be read
  answers the same whether or not it has the picture, and a picture no card shows takes the same calls as one that is
  not there.

## Exceptions

- The owner opens every picture in their library, from the public repo or their private space, on a card or not.
- Someone whose roles write a tab as the community opens every picture on it, for the editor and its picture chooser. When
  the host does not say whether they may, they may not.

## Consequences

- A change made in another app is not seen at once, for a page as for its pictures:
  - Someone taken off a list at the space host, or out of a community at the group host, is still given the answer that
    was under way. Web ends a request after 30 seconds (`REQUEST_DEADLINE_MS`), and the next one asks for a new
    credential, which the host refuses. A credential itself goes on working for 10 minutes after it was given
    (`@atproto/space` 0.1.0 in our PDS image; an hour is the most a reader accepts), so unset keeps none from one
    request to the next. `bun run check:removals` shows both on real servers.
  - A page or a public card whose level was changed on the network is held to it once our index has the new record.
    That takes as long as the index is behind, which nothing bounds.
  - On a public or signed-in page, a card another app closed or deleted on the member's private page is gone with the
    next request of a signed-in member. When that page itself cannot be read, its copy for followers, friends or chosen
    people is still shown; when only another card on it cannot, the copy is held to it all the same.
  - On a page for followers, friends or chosen people, that copy is shown until the member next saves or changes who sees
    something in unset. Reading the private page there too would cost the owner's data server a call for the page and one
    for each card.
- A member's card that names a picture kept in another store shows none to others. Unset never writes one: a picture is saved in
  the same commit as its card, and a card that moves takes a copy along. Another app could.
- A community picture costs up to three more calls to the group host for each tab it is looked for on, made side by side,
  and as many again for the tabs that said yes once the file is here.
- Reading a member's picture for an audience takes two calls to the data server fewer.

## Alternatives considered

- **The public repo first, then the private space.** One rule for every picture, but it asks a public place about
  protected content and could answer with a record the card does not mean.
- **A signed address that says who may have the picture.** No page to read again, but it would go on working after a card
  is closed or someone is taken off a list.
- **The card's key in the address, as a hint.** It saves reading a page's other cards for each picture. The API does not
  give readers the key of a protected card today, so that is a choice of its own.

## Revisit when

Pages with many protected pictures are slow, as `bun run check:page-reads` or production timings show.

## Sources

- The official space client, `@atproto/lex-space` 0.1.3: a record is addressed by its space, the repo that wrote it, its
  collection and its key.
- [0023](0023-a-pending-change-only-removes-access.md) and
  [0025](0025-ended-access-holds-before-the-records-say-so.md), which this leaves as they are.
