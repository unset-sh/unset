# 0020. Core uses community lexicons; app-specific lexicons only through add-ons

Status: proposed. Date: 2026-12-15.

## Context

unset's core must work the same for every member and stay independent of any one atproto app. Community lexicons, such
as Lexicon Community's and Standard.site's, are shared and reviewed by many apps, so data written with them stays
readable elsewhere. An app's own lexicons, such as Bluesky's, belong to that app and change on its schedule. Keeping
them out of core keeps core independent, and lets members choose whether to connect those apps.

## Decision

We will always use the protocol's own lexicons (`com.atproto.*`), because they are the standard way to work with
atproto, and we will not define a lexicon or field of our own that does what one of them already does. When core reuses
any other outside lexicon, we will use only community lexicons (Lexicon Community, Standard.site). We will use lexicons
that belong to one app, such as Bluesky's, only through add-ons. We will define our own `sh.unset.*` lexicon only when
neither the protocol nor a community lexicon covers the need.

## Exceptions

None expected. A lexicon of ours that looks like a copy but needs different behaviour gets a record saying why.

## Consequences

unset data stays portable between community apps. Features that show another app's content, such as a Bluesky post card,
come as add-ons, not core.

## Alternatives considered

Reusing any widely used lexicon in core: rejected, it ties core to other apps' choices.

## Still open

Which community lexicons groups use (the Atmosphere question). Moving bookmarks to Lexicon Community's bookmark lexicon
is decided; its switch-over plan waits on Alex's approval.

## Copies of com.atproto found

One, in sh.unset.card. Its labels field is our own list of strings with the same values as the protocol's self-labels
(com.atproto.label.defs#selfLabels), which the atproto label spec gives as the way a record labels itself. It should use
selfLabels instead, which also changes how existing cards store their labels. No other sh.unset lexicon copies a
com.atproto one. Nothing was changed in the repo.

## Sources

- atproto, [Lexicon](https://atproto.com/specs/lexicon) and [Labels](https://atproto.com/specs/label): com.atproto
  lexicons and self-labels.
- [Lexicon Community](https://lexicon.community): shared community lexicons.
