---
name: unset-architecture-review
description: Review Unset architecture proposals and changes to boundaries, contracts, data ownership or deployment using repository evidence, recorded decisions and service-neutral Well-Architected principles. Use for architecture reviews and design trade-offs, rather than routine UI or formatting edits.
---

# Unset architecture review

Produce a defensible decision about the proposed change: which requirement it serves, what the current
system does, which trade-offs matter, and the smallest justified next step. Use AWS Well-Architected as
a source of review methods for Unset's own stack and homelab. This skill does not select AWS services,
activate cloud tools or claim a complete AWS framework assessment.

## Establish the evidence

- Read the current [root instructions](../../../AGENTS.md), applicable scoped instructions and
  [stack guide](../../../docs/stack.md). Follow the root **Code Review Rules** for findings and permissions.
- Read the relevant parts of [organisation principles](../../../.claude/skills/org-principles/SKILL.md)
  and [decision records](../../../.claude/skills/org-decisions/SKILL.md). Follow supersession links;
  older records can preserve rationale while their paths, versions or workflows have changed.
- Establish the requested outcome, affected workflow and the few quality requirements that drive the
  decision. Use stated targets or measurements; label missing latency, scale, availability, recovery or
  cost targets as unknown. Do not invent enterprise requirements for a homelab deployment.
- For a rule marked "until N13" or similar, use the
  [table of changing rules](../../../docs/current-status.md#rules-that-are-changing): judge a change against what binds
  today and against its approved target, and don't report the gap between them as a defect.
- Distinguish **observed implementation**, **accepted direction**, **rejected/superseded options** and
  **unresolved choices**. Attach evidence to each decision status. A deployed dependency is not proof of
  a final provider decision; an absent implementation is not proof that an option was rejected.

The verified prior review is recorded in the 2026-11-26 commits listed in
[review lenses and provenance](references/review-lenses.md). Use those as rationale, then recheck the
current code. Do not reconstruct a missing conversation or freeze historical instructions into policy.

## Follow one real workflow

Choose a representative request or write affected by the proposal. Trace both its code dependencies
and runtime calls, including a relevant denial, concurrency or partial-failure case. Start with the
existing composition root, ports, adapter implementations, contracts and tests; a folder diagram alone
does not establish independence.

For the affected portion of Unset, inspect:

- SvelteKit route/SSR/device responsibilities, the web backend adapter and its generated Eden contract;
  Elysia modules, domain ports and composition; where vendor types, errors or policy cross those seams.
  Use [web](../../../apps/web/AGENTS.md) and [API](../../../apps/api/AGENTS.md) guidance to judge the boundary.
- Each fact's authoritative source, permitted writer, readers, public/private classification and derived
  copies. Trace Drizzle/Postgres writes, OpenFGA decisions/projections (until N13), PDS records and object storage
  separately when relevant. Check ordering, concurrent changes, idempotency and recovery; a compensating
  write may overwrite a newer legitimate change. Use [database](../../../packages/db/AGENTS.md) and
  [authorization](../../../packages/authz/AGENTS.md) guidance.
- Protocol and trust boundaries: Lexicon/XRPC compatibility, DID/URI/CID meaning, public federation,
  private app state, browser/server credentials and device-held messaging keys. Verify whether a path is
  implemented, merely provisioned or proposed. Consult [Lexicons](../../../packages/lexicons/AGENTS.md)
  and [deployment](../../../deploy/AGENTS.md) guidance rather than assuming service presence proves a feature.

Record only the facts needed to assess the change. If a runtime claim cannot be checked from authorized
evidence, identify the specific observation needed; do not turn an architecture review into live operations.

## Compare the choices

Compare the proposal with keeping the current structure and using the installed framework's supported
integration. Add alternatives only when they solve the actual requirement. For each serious option, explain:

- Which responsibility or failure it isolates, and what must still change, deploy or remain available together.
- Its effect on privacy, user ownership, interoperability and portability, including the concrete effort to
  replace a provider. Avoid speculative plugin systems or interfaces that mirror an entire vendor API.
- The maintenance, operational and migration cost; affected data/contracts; rollback or recovery limits;
  and the evidence that would favor a simpler option.

Use the relevant [review lenses](references/review-lenses.md) to expose a missed trade-off. Review only
the affected scope; do not manufacture findings to populate every pillar. For framework behaviour, verify
official documentation for the installed version. For a named AWS best practice, read its current primary
page before citing its identifier; do not infer compliance from its title or a tool's presence.

## Deliver the decision

Lead with the recommendation and its decisive evidence. Keep a short comparison when alternatives matter.
Separate actionable defects from improvements and questions. An architecture preference alone is not a defect:
show the violated requirement, concrete failure or maintenance cost and why the correction improves it here.

Use the root finding format: impact-based severity, narrow file/line evidence, applicable rule or source,
consequence and actionable correction. State what was examined, what was not verified, and any assumption
that could change the recommendation. Give the next useful check or implementation slice, with migration,
deployment ordering and recovery work where needed. Route an organisation decision through its existing
owner; do not duplicate policy or create a new ADR system. Report inline unless the user requests an artifact
or existing workflow requires one, then use the authorized location.
