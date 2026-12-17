# 0011. Repo top level: apps for what we deploy, packages for the rest

Status: proposed. Date: 2026-12-15.

## Context

A contributor should know where new code goes without asking. Bun workspaces and Turborepo use a standard split: apps
for things that are deployed, packages for everything else. Turborepo is the documented task runner on top of workspaces
and gives ordered, cached builds and tests. Turborepo's docs also say each package should have its own TypeScript config
extending a base kept in a shared config package, not a config at the root, because a root file makes every cached task
miss.

## Decision

We will keep only apps/ (what we deploy) and packages/ (all other code we write) for code at the root, plus deploy/,
docs/ and scripts/. Lexicon files live in packages/lexicons. Plugins live in packages/plugins/. We will manage
dependencies with Bun workspaces and shared catalog versions, and run tasks through Turborepo. Every package will have
its own tsconfig extending the base in a shared TypeScript config package, with no tsconfig at the root.

## Exceptions

A kind of code that fits neither apps nor packages is raised before a new top-level folder is added, and gets a record.
Each app keeps its own end-to-end tests inside its own folder.

## Consequences

Every kind of code has one obvious home. Turborepo is one more tool to learn.

## Alternatives considered

Top-level plugins/, extensions/, lexicons/ or e2e/ folders: rejected, they split the workspace for no gain. A base
tsconfig at the root: rejected, Turborepo's docs advise against it.

## Sources

- Turborepo, [Structuring a repository](https://turborepo.com/docs/crafting-your-repository/structuring-a-repository):
  apps/ and packages/, and no tsconfig at the root.
- Turborepo, [TypeScript guide](https://turborepo.com/docs/guides/tools/typescript): each package extends a base from a
  shared config package.
- Bun, [Workspaces](https://bun.com/docs/pm/workspaces) and [Catalogs](https://bun.com/docs/pm/catalogs).
