# 0018. Every PDS is treated the same, ours included

Status: proposed. Date: 2026-12-15.

## Context

unset promises members that their data stays with them, on their own PDS, wherever it's hosted. If product code used
admin access to the PDS we host, members there would get a different app from members elsewhere, and the promise would
weaken.

## Decision

We will treat every PDS the same, including the one we host. We will write only through the member's atproto OAuth grant
and read through the indexer. We will use the PDS admin secret only to operate the hosted server, never in product code.
We will resolve identities with the atproto identity library.

## Exceptions

Operating the hosted server (backups, upgrades) isn't product code and may use the admin secret.

## Consequences

Members on any PDS get the same app. Some features take longer to build because they must go through OAuth.

The index is a copy of what our Tap hears. It is used for an account only while its PDS is one Tap listens to, which today
may be our own alone; any other account's public records are read from its PDS at each visit. This is about what we hear and not
about whom we trust: the same checks apply to every PDS, and another one is covered as soon as Tap listens to it.

## Alternatives considered

Admin shortcuts for our own PDS: rejected, they break the data promise.

## Sources

- atproto, [OAuth](https://atproto.com/specs/oauth): writing to a member's repo through their grant.
- atproto, [DID](https://atproto.com/specs/did) and [Handle](https://atproto.com/specs/handle): how identities are
  resolved.
