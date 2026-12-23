# Review lenses and provenance

Read the relevant rows when a proposal crosses application, data or operational boundaries. These are
Unset-specific questions, not a checklist that every code change must satisfy. OpenFGA is part of them until N13.

| Lens                   | Questions that change an Unset decision                                                                                                                                                                                                                                                |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Operational excellence | Who owns the app, migration, protocol component and deployment? Can a failed workflow be diagnosed without recording tokens, private messages or unnecessary identifiers? Does a release have a clear verification and recovery path?                                                  |
| Security               | Where do identity and object authorization occur? What happens when OpenFGA or an upstream identity service cannot answer? Could SSR, caches, public records, images, telemetry or a developer tool cross a private-data boundary?                                                     |
| Reliability            | Which writes belong to one transaction, and which span Postgres, OpenFGA, PDS or blob storage? What happens on timeout, duplicate delivery, reordering or a later failure? Are recovery and backup claims demonstrated, and is an unrelated capability isolated from provider failure? |
| Performance efficiency | What measured workflow is slow or constrained? Check queries, indexes, connection pools, network fan-out, pagination and rendering before adding a cache, queue or service. Retain the intentional runtime/compiler arrangement unless evidence justifies a change.                    |
| Cost optimization      | Count operator time, upgrades, migrations, storage, backups and coordination alongside hardware or service fees. Does the proposal reduce a real cost compared with the current implementation and a supported framework integration?                                                  |
| Sustainability         | On the selected hosts, consider CPU/GPU use, idle processes, retained data and repeated work. Prefer justified capacity and bounded concurrency; spare RAM or a running container does not prove thermal, recovery or throughput headroom.                                             |

Apply capacity measurements, representative tests, reproducible experiments and deliberate evolution in
proportion to the decision. A realistic homelab test can be useful without pretending to reproduce unlimited
cloud scale. Failure exercises and live measurements are separate authorized work, not automatic review steps.

## Decision traps to check against current evidence

- **Provider choice:** root instructions leave long-term object storage unresolved. RustFS in a test or
  deployment file establishes current use, not final acceptance over other viable choices.
- **Historical paths:** org-0020 records the monorepo decision, but names such as `apps/server`, old test-runner
  choices and publication details must be reconciled with the current tree and later instructions.
- **Framework names:** `adapter-node` running under Bun is an explicitly documented supported integration.
  A name alone does not establish a runtime violation. Likewise, inspect installed Elysia/Drizzle capabilities
  before borrowing examples from a newer skill or release candidate.
- **Process boundaries:** the monorepo does not combine database roles, credentials or independently privileged
  processes. A worker directory or extra provider layer needs an actual responsibility; background work
  moves into the API ([0013](../../../../docs/decisions/0013-background-work-runs-inside-the-api.md)), so don't prescribe a
  new service for a recurring task. Until N29, hourly housekeeping is how the API runs one.

## Verified prior review

The product's Git history provides concrete continuity for the review mentioned as “yesterday” on 2026-11-27:

- [7c1ad44](https://github.com/unset-sh/unset/commit/7c1ad44ebf89731f4dfdcb27141013d784eaefdb),
  **Review architecture through concrete trade-offs (#115)**, 2026-11-26: actual quality requirements,
  baseline/framework alternatives, code and runtime coupling, authoritative data/writers, partial failure,
  operational cost and evidence for findings.
- [22e9f99](https://github.com/unset-sh/unset/commit/22e9f99f88eefb2f07d5a534f3dadcafac4fa38e),
  **Have Codex review hold vendors behind their adapters**, 2026-11-26: vendor boundary review.
- [7a487e5](https://github.com/unset-sh/unset/commit/7a487e5e13c2288a4740ecf90a158f831dc6941a),
  **Record why web builds with adapter-node on Bun (#10)**, 2026-11-26: evidence for the existing integration.

These commits establish recorded review guidance, not a claim to have recovered the complete conversation.
Current [root instructions](../../../../AGENTS.md), scoped instructions and code remain the sources to consult.

## Method sources

The installed [AWS Well-Architected review skill](../../../skills/aws-well-architected-review/SKILL.md)
informed evidence-backed discovery, explicit unknowns, risk calibration and trade-off analysis. Its full AWS
assessment, scoring, account-level checks and guardrail deployment procedures are separate workflows.

Primary framework pages checked 2026-11-27:

- [Framework introduction](https://docs.aws.amazon.com/wellarchitected/latest/framework/welcome.html):
  constructive review of architectural choices and their consequences.
- [Six pillars](https://docs.aws.amazon.com/wellarchitected/latest/framework/the-pillars-of-the-framework.html):
  the quality lenses adapted above.
- [General design principles](https://docs.aws.amazon.com/wellarchitected/latest/framework/general-design-principles.html):
  evidence, experimentation and evolutionary design.

This mapping is original project-specific guidance. Upstream skill content and license notices remain
unchanged in `.agents/vendor/`; refresh official sources when a review depends on their current details.
