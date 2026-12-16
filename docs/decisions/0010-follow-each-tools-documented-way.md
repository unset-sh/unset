# 0010. Follow each tool's documented way

Status: proposed. Date: 2026-12-15.

## Context

unset is meant to be the example for future development and to welcome outside contributors. Code that follows each
tool's documented way can be read by anyone who knows the tool, and the tool's own docs explain it. Conventions of our
own need explaining, drift over time, and get copied by agents. Simplicity is the most important quality of the core.
Rules read too literally also do harm, so these records must work as guides, not laws.

## Decision

We will follow each tool's official docs and normal layout, and use plain, standard names that a programmer who knows
the tool would expect. Before adding a new pattern, we will check what the official docs show and use that. We will
treat these records as guides and follow them as far as they make sense.

## Exceptions

When the official way can't do what we need, or two tools' official ways conflict, we pick the simpler option and write
down why, in a comment or a new record.

## Consequences

New contributors get up to speed from the tools' own docs, and upgrades follow the tools' own guides. We give up some
shortcuts that are quicker to write, and code that doesn't match has to change.

## Alternatives considered

Keeping our own conventions where they work: rejected, because each one needs explaining and drifts.

## Revisit when

A tool changes its documented way or drops what we rely on.

## Sources

- Michael Nygard, [Documenting Architecture
  Decisions](https://www.cognitect.com/blog/2011/11/15/documenting-architecture-decisions): the record form used here.
