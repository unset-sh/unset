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
| [0005](0005-brand-contract-and-guide.md)              | Brand: own the brand contract and its guide             |
| [0006](0006-brand-initial-contract-version.md)        | Brand: start the contract and guide at 0.1.1            |
| [0007](0007-brand-design-system-carry-back.md)        | Brand: carry back the unset.sh design system            |
| [0008](0008-brand-monorepo-only.md)                   | Brand lives only in the monorepo                        |
| [0009](0009-brand-transparent-assets.md)              | Brand: transparent marks and icons                      |

## Organisation records

Records for every unset-sh repository live in
[`.claude/skills/org-decisions/records/`](../../.claude/skills/org-decisions/records/). They are copies synced from
`unset-sh/agent-kit` and checked by `sync.mjs --check`, so they stay there; change them in agent-kit. org-0021 is
missing upstream.

## Moved records

Brand's records 0001 to 0005 lived in `packages/brand/docs/decisions/` and are now 0005 to 0009 here, in the same
order. Each one's status line names its old number. Brand's build reads 0005 and 0007 as repository records
(`packages/brand/src/contract.json`), resolved from the repository root.
