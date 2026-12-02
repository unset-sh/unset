# Jev router spike

Before changing questions, state or routing here, read [typesafe-ai](../skills/typesafe-ai/SKILL.md): one judgment per
question, decisions in code, thresholds tuned on separate cases. Sending data to TypeSafe needs the owner's data-access
approval, and a request to its API needs his approval and a key he sets.

An experiment that asks whether TypeSafe's Jev decision model can pick a specialist and a model tier from a task's
text as well as, or better than, a plain keyword table and a Sonnet judgment. The evaluation is offline, but the
router in `router/` runs as a UserPromptSubmit hook and sends each prompt's task text to OpenRouter (see
[Prompt router](#prompt-router-advisory-hook)). The plan is the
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
- **The router knows all 24 roles.** The evaluations below were run on the first 17. On 2026-12-01 `web-engineer`,
  `pr-shepherd`, `code-reviewer`, `test-engineer`, `e2e-engineer`, `documentation-engineer` and `web-designer` were added
  to `questions/roles.json`, the head's role list and five new feature questions, using the pooled head weights without a
  refit. Their confidence is untested: low-confidence picks fall back to Sonnet. Label cases for them before the next refit.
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

## Results (2026-11-30, Jev 1.14 through OpenRouter)

Router, 72 cases, draft labels. "Suggest" is the lowest probability at which a role is suggested; Jev reads
`sensitive` and `review` as flags at 0.3 to 0.7, and `sensitive` also moves the model tier to Opus.

| Method                                       | Specialist, all cases | Tier | Sensitive precision / recall |
| -------------------------------------------- | --------------------- | ---- | ---------------------------- |
| Keyword table                                | 61%                   | 49%  | 74% / 54%                    |
| Sonnet, blind to the labels                  | 89%                   | 74%  | 88% / 85%                    |
| Jev, long role text, suggest 0.6 (first run) | 46%                   | 51%  | 80% / 31%                    |
| Jev, long role text, suggest 0.2, flag 0.3   | 64%                   | 61%  | 77% / 88%                    |
| Jev, one-sentence role text, suggest 0.2     | 63%                   | 63%  | 77% / 88% (flag 0.3)         |
| Jev, one yes/no per role, suggest 0.2        | 53%                   | 61%  | 75% / 81% (flag 0.3)         |

- Lowering the suggest threshold from 0.6 to 0.2 fixes the abstentions, but Jev then only matches the keyword table
  on the specialist and stays far below Sonnet. The pass mark (85% specialist, 80% tier) is not met. One yes/no per
  role is worse than one choice. Shorter role text is about as good and uses 20% fewer tokens.
- As a flag, `sensitive` at 0.3 finds 88% of the sensitive tasks at 77% precision, close to Sonnet. `review` at 0.3
  finds 96% of them but only 37% of its flags are right.
- Tier depends on the `sensitive` flag threshold by design (a flagged task goes to Opus), so it changes with it.

Rule checks, 34 cases (17 rules, each with a subject that follows it and one that breaks it), flag at probability
0.3 or more. The subjects are short examples written for this test, so they are easier than real code.

| Method                        | Right | Precision | Recall | Missed   |
| ----------------------------- | ----- | --------- | ------ | -------- |
| Sonnet, blind to the labels   | 100%  | 100%      | 100%   | none     |
| Jev, with the quoted doc text | 100%  | 100%      | 100%   | none     |
| Jev, rule only, no doc text   | 94%   | 100%      | 88%    | k12, k18 |

At 0.5 Jev with the doc text misses one case (k12, a misspelt `+server` file name) and at 0.7 four; it raised no
false alarm at any threshold. The quoted doc text helped at every threshold. Input was 14,330 tokens for the
evidence run, about 0.06 cents. Jev answered all 72 + 72 + 72 + 72 + 34 + 34 calls with no error.

## Router with several specialists per task (tuning rounds 1 and 2)

A task can need more than one specialist, so labels in `eval/cases.json` list a lead role first and helper roles after it (empty: none needed). Scores are lead hit (the labelled lead is among the suggestions), exact set, and precision and recall over every role named. The same labels and scoring apply to Jev, blind Sonnet and the keyword table. There are 72 dev cases and 39 held-out test cases, labelled before any Jev run on them. The test cases are clear tasks written by the assistant, so they flatter every method; the dev cases are the harder, more honest number. All labels are the assistant's drafts and need a person's review.

Settings were chosen on dev only: the `hints` variant (one choice question, each role described with its job from the root guide), a role counts at probability 0.2 or more, the top role always stays as lead, and the tier rule is Haiku below difficulty 1.8, Opus from 2.3 or when `sensitive` is 0.3 or more.

|                          | dev lead hit | dev exact set | dev recall | dev tier | test lead hit | test exact set | test recall | test tier |
| ------------------------ | ------------ | ------------- | ---------- | -------- | ------------- | -------------- | ----------- | --------- |
| Jev (`hints`, dev-tuned) | 76%          | 54%           | 69%        | 69%      | 92%           | 62%            | 69%         | 72%       |
| Blind Sonnet (no tuning) | 92%          | 64%           | 87%        | 71%      | 100%          | 80%            | 91%         | 80%       |
| Keyword table            | 72%          | 42%           | 58%        | 49%      | 72%           | 41%            | 57%         | 49%       |

Findings: one yes/no per role over-selects roles (exact set under 35%); asking twice with the options reversed costs 1.6 to 1.9 times the tokens and does not beat `hints`; Jev's lead hit on dev stays about 15 points below Sonnet and it misses helper roles. The tier rule tuned on dev reaches Sonnet's level on dev but is tuned on the same cases it is scored on.

## Round 3: a fitted decision head with a Sonnet fallback

Following TypeSafe's guidance and Alex's notes: one call per task with only the task text as state, 46 atomic answers
(a yes/no per role, two escape answers `none` and `insufficient`, one choice with `none` and `insufficient_evidence`
options, 23 feature questions, difficulty, sensitive and review), and every probability logged in
`data/jev-full-2026-11-30.json` with the model Jev reports (`typesafe/jev-1.14-20261014`). Counting and the decision
are code. `eval/head.ts` fits a small pooled logistic regression (one weight set shared by all roles, three inputs per
role, plus small ones for "no role" and the tier) on dev only. Ridge strength and helper threshold come from 5-fold
out-of-fold dev predictions. The gate is fixed by rule before test: the smallest confidence at which the combined pick
is within three points of blind Sonnet on dev (lead hit, exact set, tier); below the gate the pick is Sonnet's
(`eval/sonnet.json`, a fresh blind run). Test was scored once, and the whole curve is printed for reporting, not for choosing.

|                                 | dev lead | dev exact | dev recall | dev tier | test lead | test exact | test recall | test tier |
| ------------------------------- | -------- | --------- | ---------- | -------- | --------- | ---------- | ----------- | --------- |
| Blind Sonnet                    | 0.89     | 0.63      | 0.78       | 0.78     | 0.95      | 0.80       | 0.83        | 0.69      |
| Head alone                      | 0.76     | 0.60      | 0.65       | 0.69     | 0.92      | 0.64       | 0.69        | 0.59      |
| Head, gate 0.9, Sonnet below it | 0.86     | 0.67      | 0.74       | 0.78     | 0.92      | 0.64       | 0.69        | 0.69      |
| Keyword table                   | 0.72     | 0.42      | 0.58       | 0.49     | 0.72      | 0.41       | 0.57        | 0.49      |

Dev figures for the head are out-of-fold. At gate 0.9 the head answers 54% of dev tasks and 79% of test tasks by role; on
those, its lead hit is 0.90 on dev (Sonnet 0.95 on the same tasks) and 0.94 on test (Sonnet 0.97). Findings: the head
beats the hand thresholds of earlier rounds (dev exact set 0.60 against 0.54) and the gate makes the tier as good as
Sonnet's, but on the roles it stays below Sonnet even where it is confident, and on the clear test tasks it is confident
about nearly everything, so the fallback seldom fires. It does not reach Sonnet. Use Sonnet or Haiku for routing; keep
Jev for the narrow yes/no checks. Full numbers: `data/head-report-2026-11-30.json`. Sonnet's picks and the labels are
drafts; the labels still need a person's review.

## Prompt router (advisory hook)

`.claude/settings.json` runs `node .agents/jev/router/route.ts` on every prompt (UserPromptSubmit, 30 s limit). It adds
one advisory note: the lead specialist, helpers and model tier, with the confidence, and a reminder to tell any
specialist it hands a job to to reply `HANDBACK: <role> — <reason>` when the job is not its role (see the fit check in
the specialist guide). It never blocks or changes the prompt.

- **Flow.** Jev (one call, `questions/full.ts`) answers; `data/head-weights.json` (the head of round 3, refitted on
  all 111 labelled cases by `bun eval/head.ts --export`) decides. When the head's confidence in the roles or the tier is
  under the gate (0.9), Sonnet decides through `claude -p --model sonnet` with hooks switched off for that run
  (`JEV_ROUTER_FALLBACK_MODEL` changes the model), run from the temporary folder so `AGENTS.md` and its wider specialist
  table stay out of its context; a helper outside the router's roles is dropped. If that fails the head's own pick is
  used and marked low-confidence.
- **Data flow.** The prompt text (first 4000 characters) goes to TypeSafe's Jev through OpenRouter, and to Sonnet below
  the gate. Prompts that look like they hold a secret (a private key, a known token prefix, a `password:` or `*_PASSWORD=`,
  `*_SECRET`, `*_TOKEN` or `*_KEY` assignment, a URL with `user:pass@`), commands, notifications and very short prompts
  are skipped. The filter is a pattern list (`SECRET` in `router/core.ts`), not a guarantee. Alex
  approved sending code snippets to TypeSafe on 2026-11-30; whether whole prompts may go is for him to confirm.
- **Off without a key, and says so.** It needs `OPENROUTER_API_KEY` in the environment and Node 22.18 or newer. With no
  key it shows one system message per session; a missing SDK or any other error shows a system message too. It always
  exits 0. When the Sonnet fallback fails, the log entry carries `fallbackError`.
- **Cloud project threads.** They start in the folder above the repositories, so this repository's
  `.claude/settings.json` is not read there. `.agents/tools/setup-cloud.sh` installs the same hook in
  `~/.claude/settings.json` with `--user-hook`; that copy stands down when the session's project is this repository.
  A thread's prompt is a wake in harness markup: only the person's message and the coordinator's note are routed
  (`taskText` in `router/core.ts`).
- **Log.** `.agents/artifacts/router-log.jsonl` (gitignored): time, session, source, roles, tier and confidences, never the
  prompt. With `bun scripts/handbacks.ts report` (handback log) it shows how often a suggestion was wrong.
- **Retuning.** Rerun `node eval/run-full.ts` for new Jev answers, `bun eval/head.ts` for the honest dev and test numbers,
  and `bun eval/head.ts --export` for new weights. Round 3 found the head below Sonnet on roles by itself; the gate and the
  handback are what keep a wrong pick cheap.
