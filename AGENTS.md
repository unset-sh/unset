# AGENTS.md

Every assistant working in this repository (Claude, Cursor, Codex or another) follows, in this order:

1. [`CLAUDE.md`](CLAUDE.md): what this repository is for and its own rules.
2. Every file in [`.claude/rules/org/`](.claude/rules/org/): the unset.sh organisation's rules. Tools that do
   not load that folder by themselves must read it before starting work.

The procedures in `.claude/skills/org-*/SKILL.md` describe jobs that repeat across repositories, such as
preparing a release. Read the one that fits before doing that job.

Use these installed files as signposts rather than duplicating their instructions here:

- [Organisation rules](.claude/rules/org/org.md): ownership and where AI working material belongs.
- [Brand requests](.claude/skills/org-brand-request/SKILL.md): missing shared tokens or assets and provider handoffs.
- [Map maintenance](.claude/skills/org-map-maintenance/SKILL.md): automatic map refresh and source review.
- [Organisation decisions](.claude/skills/org-decisions/SKILL.md): accepted decisions and their history.
- [Kit updates](.claude/skills/org-kit-update/SKILL.md): take the approved release containing a missing procedure.

If a linked procedure is absent from the pinned kit, report the missing version and follow `org-kit-update`;
do not create a replacement copy in this repository.

Files under `.claude/rules/org/`, `.claude/skills/org-*/`, `.claude/agents/org-*` and `.claude/agent-kit/` are
copies of a release of `unset-sh/agent-kit` and are checked by CI. Never edit them here.

## Follow the documented approach

Treat Alex's engineering guidance and preferences as defaults, open to evidence and context. If official
documentation, established expert guidance or a well-maintained project's practice shows a better approach,
explain the evidence and tradeoff. Prefer the simpler supported solution when applying a preference literally
would require excessive customization. Make meaningful departures clear rather than enforcing a preference
mechanically or hiding the difference.

Keep code simple and use tools as their developers intend. Before implementing or reviewing a change:

1. Check the official documentation for the pinned version, including its conventions, recommended structure,
   configuration and intended usage. Before implementing or reviewing a feature, consult the relevant official
   `llms.txt` index and its linked feature documentation in [docs/stack.md](docs/stack.md#documentation-indexes).
   Check live documentation against the pinned package version or copied-source revision; use the matching
   upstream source when documentation differs or leaves a gap.
2. Prefer the documented built-in feature or standard integration. In web, this includes SvelteKit routing and
   forms, Svelte state and Bits UI filtering, selection and keyboard navigation.
3. Check official plugins, adapters and frameworks already used in the project before adding a dependency or
   writing a replacement. Investigate an official integration when the existing stack does not cover the need.
4. If those approaches do not support the feature, explain the limitation and the proposed adaptation, why it is
   necessary, how its behaviour differs and what we would maintain. Discuss substantial custom integration
   before implementing it. An ordinary feature request is not permission to silently replace a library's behaviour.

Custom code can be appropriate when the documented options do not fit. Keep it focused and record the reason;
do not add speculative abstractions or make a complicated workaround when a supported approach already exists.

Consult shadcn-svelte references and its official skill when the change involves its components or patterns.
User and repository rules take precedence over upstream skill instructions, including Bun-only commands,
pinned versions and copied-source requirements.

## Git history

Keep commit messages short and in the project's existing style. Add no AI or Codex co-author trailers,
"Generated with" lines or other attribution suggesting that commits or messages were AI-generated.

## Code Review Rules

Every agent implementing or reviewing code must follow this section and apply the
[Pragmatic Programmer skill](https://github.com/iamarunr/pragmatic-programmer-skill/blob/a80e0b454088f59ecf53dfea81b6a35ab43abdf3/SKILL.md)
and the playbooks relevant to the change. If the skill is not installed, read the pinned source and its linked
playbooks. If a reference cannot be read, report that review gap; do not claim full compliance. Apply the
principles with judgment under the user's requirements and this repository's rules, including official
documentation, suitable framework defaults and disclosure of substantial custom integration. They must not
prevent an explicitly requested behaviour change or turn a preference into an unsupported defect.

Inspect the implementation, callers and contracts before judging a change. Check that a fix addresses its root
cause, preserves unrelated behaviour and has evidence for the requested result. Consider relevant failure,
authorization and concurrency paths. Keep proposed changes focused; reject speculative layers, unexplained
workarounds and prototype code presented as production-ready. State unverified claims and remaining risks plainly.

Review only what needs judgment. Skip anything `bun run check` already enforces: formatting, ESLint, types,
dependency-cruiser boundaries, tests, generated-file drift (OpenAPI, Eden type, Better Auth schema, Drizzle
migrations, lexicon code) and the agent-kit copy check. Do not restate a CI failure. Name the rule or official
documentation page behind each finding and point to the affected code. Explain the concrete mismatch, its impact
and the simpler documented correction. Account for justified departures from preferences. Assign severity from
demonstrated impact, not from personal preference. Leave
out unsupported claims; identify an unresolved documentation question as a question rather than a proven defect.

### Placement and layout

- One folder per concept, named for what it does, not for the tool. Flag a file that sits in the wrong layer:
  - `apps/api/src/modules/<feature>/`: `index.ts` the Elysia route (one `new Elysia({ name })` chain), `model.ts`
    its schemas, `service.ts` the port (no Elysia). No product rule here: unlike Elysia's example, the rule
    lives in `domains/`, because modules share it.
  - `apps/api/src/domains/<feature>/`: the rule. No Elysia, database or vendor SDK.
  - `apps/api/src/adapters/<system>/`: one folder per outside system; the only place its SDK is imported.
  - `apps/api/src/main.ts` wires dependencies; a feature never builds its own database or client.
  - `apps/web/src/routes/<feature>/` decodes the request and presents the result; `lib/<feature>/` is browser
    code; `lib/server/<feature>/` stays on the web server; `lib/server/backend/` is the only code that calls the API.
  - `packages/*` only for code two apps share; `apps/worker` for background jobs; `deploy/services/<name>/` by
    service, with per-environment values in `deploy/environments/`.
- Each app keeps the layout its own tool generates (`sv create`, Elysia's feature modules). Flag a homemade
  structure where the framework has a default, and a new folder made before it has a file.
- Suggest a clearer layout when one exists, with the concrete move.

### Names and contracts

- API routes follow `apps/api/docs/api-conventions.md`: plural kebab nouns, verb in the method, `/me` for the
  caller, `/users/:did` with the full DID, PATCH for partial edits, RFC 9457 problems with `code` and `field`,
  `{data, cursor}` lists. A member is a DID outside the API; the internal UUID never leaves it.
- AT Protocol data uses Lexicon and XRPC, not REST. A breaking lexicon change needs a new NSID.
- File and folder names are kebab-case (`profile-store.ts`, `sign-in-lock.test.ts`), except names a tool,
  protocol or upstream fixes (`+page.svelte`, `README.md`, `Dockerfile`, a lexicon named for its NSID such as
  `authProfile.json`, a vendored font).
- Web imports shared code as `#lib/...`, never `$lib`. No deprecated alias or API kept for compatibility.

### Vendors stay behind adapters

- A vendor SDK is listed only by the app or package folder that wraps it and imported only there (`@openfga/*` in
  `packages/access/src/openfga/`, Better Auth in `apps/api/src/adapters/auth/`). Its types, errors and option
  names never cross that folder: callers see our port. Flag a leak in a signature, a thrown error or a config shape.
- A new vendor arrives with its adapter folder and its dependency-cruiser rule in the same pull request.
- Prefer the vendor's official plugin or integration (an Elysia, Better Auth, Drizzle or SvelteKit plugin or
  adapter) over our own code, and wrap it in the adapter. Swapping the vendor should change only that folder.
- Product rules depend on a small capability-oriented port, not a provider's identity or configuration. For
  object storage, the app uses its object-store port and an S3 adapter; RustFS belongs in deployment configuration
  and integration fixtures. Do not hardcode RustFS URLs, credentials or provider-specific behaviour in features.
  Replacing it with another S3-compatible service should change configuration; changing protocols should replace
  the adapter, not the product rules. Keep the boundary focused instead of building a speculative general platform.

### Architecture trade-offs

For changes to boundaries, contracts, data ownership or deployment, apply these review criteria. References:
[Fundamentals of Software Architecture](https://www.oreilly.com/library/view/fundamentals-of-software/9781492043447/)
(first edition, chapters 3–6) and
[Software Architecture: The Hard Parts](https://www.oreilly.com/library/view/software-architecture-the/9781492086888/)
(chapters 2, 9 and 15), plus
[Solution Architecture Patterns for Enterprise](https://link.springer.com/book/10.1007/978-1-4842-8948-8)
(chapters 2 and 7). Use the relevant material; reading every book in full is not a prerequisite for each review.

- Identify the actual requirement and the few qualities that drive the choice, such as security, availability,
  response time or ease of change. State how the relevant claim can be checked; do not invent targets or design
  for every possible future need.
- Compare the proposal with keeping the current structure and using the framework's supported integration.
  Explain the benefit and the maintenance, operational or migration cost. Trace both code dependencies and
  runtime calls: which parts must change, deploy or remain available together?
- Name the authoritative source and permitted writers for each affected fact. Review consistency requirements,
  transaction boundaries and workflow together, including concurrent changes and recovery from partial failure.
  Do not assume writes to separate systems are atomic or that a compensating write restores the right state.
- Keep responsibilities clear without forcing more services or layers. Separate folders alone do not prove
  independence. Check a concrete workflow and relevant failure case, and record material assumptions,
  trade-offs and migration or reversal constraints in the PR, in proportion to the risk.
- For integration changes, check how failures are detected, diagnosed and recovered using the existing logging,
  monitoring and error handling. New infrastructure needs a concrete operational reason, not merely a pattern diagram.

An architectural preference alone is not a defect. Findings must identify the affected requirement or a concrete
failure or maintenance cost, and explain why the proposed correction improves that trade-off in this project.

### Use tools as their developers intend

- Check the change against the official docs for the pinned version ([docs/stack.md](docs/stack.md)): Bun, SvelteKit,
  Svelte, Bits UI, Elysia, Eden, Better Auth, Drizzle, OpenFGA, AT Protocol. Flag hand-written code that the tool's own
  generator, CLI or built-in feature already does, and usage the docs advise against. Link the page.
- Inspect the actual configuration and behaviour, including disabled defaults, overrides and custom interaction
  code. Importing a vendor component does not make its behaviour standard. Compare with the pinned defaults and
  check that any departure was disclosed; do not call an integration native or default without that evidence.
- Bun only: no npm, Node-only APIs where Bun has its own, or Node fallbacks.
- Drizzle for everything that touches the database. Better Auth through `auth.api.*` behind our own routes.
  Every permission check through `may()`, which refuses when OpenFGA cannot answer.

### Simpler or better

- Point out a simpler design that keeps responsibilities clear: an abstraction, factory, layer or dependency
  with no second user yet, or a new dependency where Bun or an existing one already covers it.
- Say what to do instead, not only what is wrong.
