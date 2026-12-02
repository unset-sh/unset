# org-0025. The brand and rendering repositories retire into the product repository

Status: accepted (2026-12-02, Alex, 17:09Z: "yes", answering "Should I move publishing to the monorepo and repoint
docs and the logo so both [brand and rendering] can go?"). Earlier the same day (17:02Z): "I believe brand should
be good to delete sooner or later as well since we have it as a packages/ same with rendering".

## Context

org-0020 moved brand and rendering into `unset-sh/unset` as `packages/brand` and `packages/rendering`, kept brand
published for consumers outside the monorepo, and stopped publishing rendering (point 8). The old repositories
stayed: `unset-sh/brand` still ran the only release of `@unset-sh/brand`, its issues were the request queue of
org-0008, docs.unset.sh installed brand from an archive of it, and the organisation profile drew its logo from it.
The monorepo's copies are newer than both repositories, which add only their own CI, lock and settings files.

## Decision

1. **Brand releases from `unset-sh/unset`.** `.github/workflows/release-brand.yml` calls tooling's
   `releases-package.yml` with `directory: packages/brand` and `tag-prefix: brand-`, behind the same `release`
   environment and approval (org-0010, org-0012). Tags are `brand-v<version>`. The first release from there raises
   the version past the last one `unset-sh/brand` published.
2. **Rendering stays unpublished** (org-0020 point 8). Released versions stay in the registry.
3. **Brand requests are `unset-sh/unset` issues labelled `brand`.** This supersedes org-0008 point 1 for where a
   request goes. Points 2 to 4 stand: the handoff lives in the `org-brand-request` skill, working material in
   agent-kit.
4. **Other repositories take brand from the monorepo**, pinned to a full commit of `unset-sh/unset` (the docs site,
   the organisation profile) or to a released `@unset-sh/brand` version.
5. **`unset-sh/brand` and `unset-sh/rendering` may be deleted** once nothing points at them, by Alex. This
   supersedes org-0020 point 3's "archived, not deleted" for these two; their history is already merged into
   `unset-sh/unset`.

## Consequences

- Open brand issues move to `unset-sh/unset` with the `brand` label, then close in brand with a link.
- `rules/org.md` names `unset-sh/unset` issues for brand requests.
- `.github`'s `repos.json` drops brand and rendering, and its profile logo comes from the monorepo.
- docs.unset.sh builds its brand assets from `packages/brand` at a pinned `unset-sh/unset` commit.
