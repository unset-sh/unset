# Method

Unset's words stay: boundary, port, adapter, domain, composition root.

## New structure

When the proposal adds a layer, port, package, registry, or adapter, read the matching parts of `.claude/skills/org-principles/architecture-instructions.md`: smallest useful contract, adapters, dependency direction, composition versus registries, clarity before reuse, and reversibility.

Apply these tests:

- **Deletion test.** Remove the proposed module in your head. If the complexity disappears, it is a pass-through. If it comes back at every caller, the module is doing work.
- **One adapter.** A seam with a single implementation is hypothetical. Add it when a second real adapter exists, or when replacement is a requirement of this change.
- **Tracer bullet.** One thin path through the layers that already exist, before any new layer. A prototype answers one question and stays out of production code.
- **Reversible.** Spend the design on stored data, public contracts, and provider choice. Keep a local helper simple.

The book source for tracer bullets, orthogonality, and reversible decisions is the Pragmatic Programmer architecture playbook pinned from root `AGENTS.md`: <https://github.com/iamarunr/pragmatic-programmer-skill/blob/a80e0b454088f59ecf53dfea81b6a35ab43abdf3/references/architecture.md>. Read it when the organisation instructions do not already settle the question.

Reviewed on 2026-11-28 and left uninstalled: Matt Pocock's `codebase-design`, `improve-codebase-architecture`, and `domain-modeling` at `mattpocock/skills` commit `bbadaa631c37af594e5a05c9cefacd9956136b18`. The deletion test and the one-adapter test above are the parts that apply. Keep Unset's vocabulary and its existing decision records.
