# How agents work in this repository

The root [AGENTS.md](../AGENTS.md) holds the rules. This page holds the plugin, skill and specialist workflow it points to.

## Ponytail

The Ponytail plugin, turned on in `.claude/settings.json`, adds its coding rules to every session and specialist:
the smallest complete change, `shortcut:` comments, and a closing line on what was skipped and what is risky.
Where it and these files differ:

- The structure here wins: API ports and adapters (until N17, [what changes](../docs/current-status.md#rules-that-are-changing)), and separate HTTP, domain and UI models, are the existing
  structure Ponytail keeps.
- Tests come first for new logic and bug fixes (`superpowers:test-driven-development`), at Ponytail's size: one
  small test for new logic, and a test that reproduces the bug. Authentication and authorization changes also
  test their denied, unavailable and wrong-user paths.
- A specialist's handoff follows the specialist contract. A `HANDBACK:` reply is that line alone, without
  Ponytail's closing lines.
- Reports go to `.agents/artifacts/`, `/ponytail-debt`'s ledger included. Reviews and audits answer in the reply
  unless a file is asked for.
- `code-reviewer` owns reviews and runs `/ponytail-review` as its lean pass.

## Superpowers

The Superpowers plugin, also on for everyone, supplies the process skills. Use them with these repository choices:

- Before a feature, change of behaviour or design: `superpowers:brainstorming`, then `superpowers:writing-plans`.
- Bugs and unexpected behaviour: `superpowers:systematic-debugging`. Before saying work is done:
  `superpowers:verification-before-completion`. Review feedback: `superpowers:receiving-code-review`.
- One git worktree per feature or implementation (`superpowers:using-git-worktrees`), on a `claude/<task>` branch cut
  from the fetched `staging`. To finish (`superpowers:finishing-a-development-branch`), push and open a pull request
  into `staging`; `pr-shepherd` merges it through the queue, and `git-engineer` removes the worktree afterwards. Never
  merge locally.
- Requesting a review (`superpowers:requesting-code-review`) dispatches the `code-reviewer` specialist with the base
  and head commits, not a general-purpose agent.
- Splitting work across agents (`superpowers:subagent-driven-development`, `superpowers:dispatching-parallel-agents`)
  uses the specialists in the [specialist guide](specialists/README.md), one writer per file.
- Writing or changing a skill follows `superpowers:writing-skills` for the process (a failing scenario first, then
  the skill, then the scenario again) and [writing-for-agents](skills/writing-for-agents/SKILL.md) for the
  wording.

`AGENTS.md` is the shared instruction source; each `CLAUDE.md` imports its adjacent `AGENTS.md`. Edit instructions
with [writing-for-agents](skills/writing-for-agents/SKILL.md).

## Specialist delegation

The top-level session delegates a bounded job a specialist owns when it is more than a routine edit or needs an
independent review: reviews to `code-reviewer`, PR upkeep and queueing to `pr-shepherd`, tests to `test-engineer` or
`e2e-engineer`, page design to `web-designer`, docs to `documentation-engineer`. It does routine edits, one-line
fixes and anything needing a back-and-forth itself. A specialist does its own job and never re-delegates.

The coordinator passes each bounded job to one specialist and keeps one writer per file. Pick the specialist
whose job matches the specialist guide; the description in `.claude/agents/` names its neighbours, so a job that touches
two owners goes to the owner of the files that change, with the other as a handoff. Roles, skills, tools, models
and completion checks: [specialist guide](specialists/README.md). A specialist that is not the right fit
stops and replies `HANDBACK: <role> — <reason>`; the coordinator re-dispatches.

The [specialist guide](specialists/README.md) lists every role and the job to pass it.

## Shared skill routing

Skills load by description. Read [skill-routing.md](skill-routing.md) before architecture or
deployment design, TypeScript workspace or compiler work, authentication, authorization or untrusted input,
security review, dependency or secret scanning, and human documentation: it names the skill and the tools for
each. Context7 stays off until installed guidance leaves a version question unanswered, and then receives only
the library name and a short question. Read the linked `SKILL.md` directly when a client omits it from its native list. Tool launchers, MCP
profiles and Context7 rules are in [tools/README.md](tools/README.md) and the routing file.

## Reviews, landing and scope

- `code-reviewer` owns reviews and their rules: the Pragmatic Programmer check
  ([pinned guide](https://github.com/iamarunr/pragmatic-programmer-skill/blob/a80e0b454088f59ecf53dfea81b6a35ab43abdf3/SKILL.md)),
  the framework-first check, dead code and the finding format ([definition](specialists/claude/code-reviewer.md)).
- `git-engineer` writes the pull request sections and `pr-shepherd` fixes them. `pr-shepherd` enqueues a PR once Alex
  or the coordinator marks it ready. Automated review does not authorize merging, approving or enabling auto-merge.
- Local inspection does not prove CI, browser, deployment or specialist dispatch success. Verify affected generated
  contracts and provenance, and review the final diff.
- Guidance installation does not authorize application dependencies, a release candidate or another runtime.
- Brand keeps its own formatting and checks. Package publication keeps its existing release owner until an approved
  migration moves it here.
- Mobile apps are planned; create a folder with its first real responsibility. Add no new worker:
  background work moves into the API ([0013](../docs/decisions/0013-background-work-runs-inside-the-api.md)) one kind at a
  time, graph and page work with N14, plugin events with N15, hourly housekeeping with N29 and Tap with N34. Until its row
  has passed its checks, each stays with the process that owns it today
  ([what changes](../docs/current-status.md#rules-that-are-changing)). PDS
  image customization, shared automation and organisation policy have other owners: get scope before editing or
  publishing there. `Undefined6799/unset` stays read-only.
