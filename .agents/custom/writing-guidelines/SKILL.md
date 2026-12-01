---
name: writing-guidelines
description: Review docs and prose for Writing Guidelines compliance. Use when asked to "review my docs", "check writing style", "audit prose", "review docs voice and tone", "review UX copy", or "check this page against the writing handbook".
metadata:
  author: vercel
  version: "1.0.0-unset"
  argument-hint: <file-or-pattern>
---

# Writing Guidelines

Review files for compliance with Writing Guidelines.

## How It Works

1. Read the bundled rules at [command.md](../../vendor/vercel-labs--writing-guidelines/command.md). Do not fetch rules from the network.
2. Read the specified files (or ask the user for files or a pattern).
3. Check against the rules.
4. Output findings in the terse `file:line` format the rules file describes. Where it says `$ARGUMENTS`, use the files or pattern the user asked to review.

## Rules source

The rules are a snapshot of `vercel-labs/writing-guidelines` at commit `11483f8b60f3a90aa396b07a3cfbc32d42741162`, `command.md`, SHA-256 `fb638d7821bb4472e4492aedcfb51f2636c7d31d34ff9f01cca5bcdce9b1841f`. This repository's copy of the skill differs from upstream in one way: upstream's `SKILL.md` tells the agent to fetch the rules from the `main` branch at run time; this one reads the pinned snapshot, so the reviewed rules cannot change under the agent.

Some rules are specific to Vercel's own documentation (`meta.contentType`, dashboard deep links, Vercel product URLs). Apply the voice, tone, clarity, structure and formatting rules to this repository's prose, and skip the Vercel-specific ones.

## Updating the snapshot

Choose a newer upstream commit older than the 72-hour tool-install cutoff, copy `command.md` and `LICENSE` from it into `.agents/vendor/vercel-labs--writing-guidelines/`, review the diff, and update the commit and SHA-256 above and the manifest entry in `.agents/installed-skills.json`.
