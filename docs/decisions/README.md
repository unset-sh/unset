# Decision records

This repository's own decisions. Each record is `NNNN-title-with-dashes.md`, written from [the template](template.md).
Numbers are never reused, and an accepted record is not edited: a later one supersedes it, and the old one's status
line names it. New records for this repository go only in this folder.

| Record                                                | Decision                                                |
| ----------------------------------------------------- | ------------------------------------------------------- |
| [0001](0001-card-grid-format.md)                      | How the profile page's card grid is stored (lexicon)    |
| [0002](0002-type-only-edges.md)                       | Type-only imports may form cycles and reach the API app |
| [0003](0003-agent-sessions-are-their-own-kind.md)     | Agent sessions are their own kind                       |
| [0004](0004-recovery-proves-identity-inside-unset.md) | Recovery proves identity inside unset first             |

## Records kept elsewhere

- **Brand:** five records in [`packages/brand/docs/decisions/`](../../packages/brand/docs/decisions/). They stay there
  because brand's build (`packages/brand/scripts/build.mjs`) refuses contract source paths outside the package.
- **Organisation:** records for every unset-sh repository, in
  [`.claude/skills/org-decisions/records/`](../../.claude/skills/org-decisions/records/), synced from
  `unset-sh/agent-kit` and checked by `sync.mjs --check`; change them there. org-0021 is missing upstream.
