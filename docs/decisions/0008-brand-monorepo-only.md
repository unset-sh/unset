# 0008. Brand lives only in the monorepo

Status: accepted by the owner. Date: 2026-12-02. Brand decision 0004 until it moved here.

## Context

The brand was published from `unset-sh/brand` and released with Changesets.

## Decision

`packages/brand` in `unset-sh/unset` is the only source of truth for the brand.
It is a private workspace package: not published to GitHub Packages, not
released as `brand-v` tags, not synced to `unset-sh/brand`, and its guide is not
deployed. Web, chat, `packages/ui` and `packages/rendering` depend on it with
`workspace:*` and take a change on their next build.

This supersedes the release and publication parts of decisions
[0005](0005-brand-contract-and-guide.md) and [0006](0006-brand-initial-contract-version.md),
and the Changesets workflow: pending changesets were folded into
`CHANGELOG.md` under Unreleased.

## Consequences

Consequences outside this repository: docs.unset.sh stays on the brand it has
pinned (the retired `unset-sh/brand` 0.1.1 archive) until it is pointed
elsewhere; the old `unset-sh/web` repository stays on 0.1.1; agent-kit's
brand-request rule still names `unset-sh/brand` issues until agent-kit changes it.
