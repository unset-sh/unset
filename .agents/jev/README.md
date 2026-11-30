# Jev router spike

A small, offline experiment. It asks whether TypeSafe's Jev decision model can pick a specialist and a model tier
from a task's text as well as, or better than, a plain keyword table and a Sonnet judgment. Nothing here runs as a
hook, and nothing in this folder changes how any agent works. The plan is the
[Jev decision plan](https://claude.ai/artifact/YaRnAbuuo1zb9tcZgRM6UB); this folder is its phase 1.

## What is here

| Path                    | What it is                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------- |
| `questions/router.json` | The four questions: specialist (choice), difficulty (score), sensitive and review (yes/no). |
| `eval/cases.json`       | 72 labelled tasks: 60 from staging commits, 12 written for roles the commits do not cover.  |
| `eval/baseline.json`    | The static keyword table Jev has to beat.                                                   |
| `eval/score.ts`         | Tier mapping and the agreement numbers. Pure functions, tested in `eval/score.test.ts`.     |
| `eval/run.ts`           | The runner. Reads the specialist list from `.agents/specialists/claude` at run time.        |

## Read this before trusting any number

- **The labels are drafts.** Claude wrote them from each change's diff area. Alex should review them first.
  The task text is the only thing a method sees, never the changed paths.
- **The baseline table was written after reading the cases**, so it is tuned to them and optimistic. If Jev does
  not clearly beat it, the table wins.
- **The specialist list is the 17 roles on `staging`.** The roles added after the list was last updated
  (for example `pr-shepherd` and `documentation-engineer`) are not in it yet. Add them to the list and the
  cases before a real decision.
- **Thresholds are starting values** from TypeSafe's docs and the plan, pinned in `eval/score.ts`:
  suggest a specialist at 0.6 or more, flag `sensitive` or `review` at 0.7 or more. Haiku below difficulty 1.5,
  Opus from 2.5 or when `sensitive` is flagged.

## Run it

Offline, no key, no network:

```sh
cd .agents/jev
bun install
bun test eval
node eval/run.ts --baseline
```

With Jev, through OpenRouter (the route Alex chose; unverified until the first real call):

```sh
export OPENROUTER_API_KEY=...   # set in your shell or environment, never in a file or in chat
node eval/run.ts
```

Run the runner with Node 22.18 or newer, not Bun. `@typesafe-ai/sdk` 0.7.0 fails on Bun 1.4.4 with "Body already used": its response buffering reads a cloned body, which Bun counts as used. Tests and the offline baseline run on Bun as usual.

The runner sends only the task text (at most 4,000 characters) and the question set. It writes a report to
`.agents/artifacts/` (not committed) and prints the numbers. `JEV_MODEL` and `JEV_BASE_URL` override the default
`jev-1.14` and `https://openrouter.ai/api`. OpenRouter's public model list shows `typesafe/jev-router`, not `jev-1.14`, although `jev-1.14` answered correctly in the first run. Check the OpenRouter activity page to see which model was billed before relying on that id. Cost for one run is a few cents at $0.042 per million input tokens.

## Pass mark from the plan

Jev counts as worth adopting if it agrees with the labels on the specialist at least 85% of the time and on the
tier at least 80% of the time, and clearly beats both the table and the Sonnet judgment on the same cases.

## First result (2026-11-30, Jev 1.14 through OpenRouter, 72 cases)

| Method                      | Specialist, all cases | Specialist, when it suggested one | Suggested | Tier |
| --------------------------- | --------------------- | --------------------------------- | --------- | ---- |
| Keyword table               | 61%                   | 61%                               | 100%      | 49%  |
| Sonnet, blind to the labels | 89%                   | 89%                               | 100%      | 74%  |
| Jev, suggest at 0.6         | 49%                   | 75%                               | 65%       | 57%  |

Jev did not reach the pass mark: it declined to pick a specialist on 25 of 72 tasks (most often api-engineer,
svelte-file-editor and atproto-engineer), was weakest on agent-tooling-engineer, and its `sensitive` flag found
only 35% of the sensitive tasks. The input was 104,712 tokens, about 0.4 cents. These numbers are one run on draft
labels, so they show a direction, not a verdict. Untried: a lower suggest threshold, shorter role descriptions,
and splitting the specialist question into a yes/no per role.
