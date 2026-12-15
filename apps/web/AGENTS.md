# Web instructions

Apply the root [AGENTS.md](../../AGENTS.md). This app owns SvelteKit pages, SSR, sessions, screens,
browser/device integrations and its image. API owns product operations, brand owns the visual contract,
and `deploy/` owns topology and selected releases.

For delegated shared component or visual-contract work, use `design-system-engineer`; use
`browser-qa` for bounded interaction/acceptance checks. `web-engineer` owns routes, load functions, form
actions, hooks, web sessions and the backend adapter; `svelte-file-editor` handles assigned component edits. Follow the [specialist guide](../../.agents/specialists/README.md)
and keep one writer per file.

## Skills and tools by task

Load the matching skills before the work, as the root says. Select by the behaviour being changed, including server code in this app, rather than loading the entire
frontend inventory.

| Task                                                                  | Required guidance                                                                                                                                                                                                                                                                                           | Tools when needed                                                                                                                           |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Create, edit or analyze `.svelte`, `.svelte.ts` or `.svelte.js`       | [svelte-code-writer](../../.agents/skills/svelte-code-writer/SKILL.md) and [svelte-core-bestpractices](../../.agents/skills/svelte-core-bestpractices/SKILL.md). Use the `svelte-file-editor` specialist when available and the pinned Svelte analyser; report unavailable tooling.                         | `svelte` MCP analysis/docs in the web profile; `eslint` MCP for relevant diagnostics. Serena currently covers TypeScript, not Svelte files. |
| UI primitives, styling, component composition or registry changes     | [shadcn-svelte](../../.agents/skills/shadcn-svelte/SKILL.md) and [brand instructions](../../packages/brand/AGENTS.md). For SvelteKit/Tailwind/Bits UI behaviour, use the installed skills and source. [The stack guide](../../docs/stack.md#documentation-indexes) records where the official indexes live. | Pinned `shadcn-svelte` CLI; Svelte analyser; one browser tool for changed interactions.                                                     |
| UI SDK integration or agent-accessible UI                             | [ui-sdk](../../.agents/skills/ui-sdk/SKILL.md), including Svelte and keyboard/focus/ARIA references. The beta direction is approved; runtime/component migration remains separate work.                                                                                                                     | Svelte analyser plus Playwright or Chrome DevTools; no UI SDK MCP server is configured.                                                     |
| Session caching, rate limits or other Valkey-backed behaviour         | [valkey](../../.agents/skills/valkey/SKILL.md); preserve the server-only credential and connection boundary.                                                                                                                                                                                                | Bun/Vitest and an authorized disposable Valkey fixture; no Valkey MCP is configured.                                                        |
| Permission-dependent screens or requests                              | [openfga](../../.agents/skills/openfga/SKILL.md) and [access instructions](../../packages/authz/AGENTS.md) to understand the permission contract. Enforce it through API; browser code never calls OpenFGA directly.                                                                                        | `openfga-docs` for permission semantics; API/access tests enforce the boundary, never browser-to-OpenFGA calls.                             |
| Strict TypeScript diagnostics or contract type resolution             | [typescript-strict](../../.agents/skills/typescript-strict/SKILL.md) for strictness errors; [typescript-publish-types](../../.agents/skills/typescript-publish-types/SKILL.md) for exported declaration resolution. Preserve the existing compiler/checker split.                                           | `svelte-check --tsgo` via the package check; Serena research for TypeScript symbols.                                                        |
| Browser reproduction, interaction or accessibility verification       | [playwright-cli](../../.agents/skills/playwright-cli/SKILL.md) for browser automation; use the `web` profile for Playwright or `browser-debug` for Chrome DevTools. Tool availability does not install a Playwright app test suite.                                                                         | Playwright MCP/CLI (web profile) or Chrome DevTools (browser-debug profile), one controller per browser session.                            |
| Security review of SSR, sessions, redirects, headers or browser input | [web-security-review](../../.agents/skills/web-security-review/SKILL.md), alongside the root security guidance.                                                                                                                                                                                             | Semgrep CE/ast-grep for targeted source checks; browser tools for the affected flow.                                                        |
| Web image or container build                                          | [docker-build-strategies](../../.agents/skills/docker-build-strategies/SKILL.md); topology and rollout follow [deploy instructions](../../deploy/AGENTS.md).                                                                                                                                                | Docker build/inspection and Trivy for the selected image.                                                                                   |

TanStack skills serve the brand table and virtual-list work; see the brand instructions. Do not infer a new web dependency from an installed skill. For a change spanning
web and API, follow both guides and verify the generated contract and its consumer together.

## Svelte and component ownership

- Use installed Svelte 5/SvelteKit 3 APIs and version-matched documentation. Prefer framework routing, forms,
  load functions, state and error handling. Explain substantial custom integration before replacing defaults.
- SvelteKit configuration lives in `vite.config.ts` through `sveltekit()`. Do not add `svelte.config.js`
  from older guidance. Use `#lib/...` imports with extensions, never `$lib`; route types use `./$types`.
- Routes decode requests and present results. Browser-safe code stays in `src/lib/`; server-only work in
  `src/lib/server/`. Only the backend adapter calls API. Never ship private API adapters, database clients
  or server credentials to the browser.
- Within `src/lib/`, a feature's framework-free logic and its tests live in `src/lib/<feature>/` (`card-board/`,
  `image-library/`, `shell/`), and its Svelte components in `src/lib/components/<feature>/`, with helpers only those components use
  beside them. The pinned shadcn-svelte copies and the icon live in [packages/ui](../../packages/ui/AGENTS.md)
  (`@unset-sh/ui/components/...`); app components that compose them sit in `src/lib/components/`.
- Consume `@unset-sh/api/app` as a type-only workspace contract. Map every declared problem code in the
  appropriate backend adapter and preserve exhaustive checks.
- Preserve shadcn-svelte's documented keyboard, selection and filtering behaviour.
  The copies in `packages/ui/src/lib/components/ui/` are recorded in its `source.json` with import rewrites from
  `packages/ui/components.json`. Brand is to be reworked around the official shadcn-svelte workflow; update component
  sources, provenance and checks together as that migration reaches web. The existing copy pipeline is
  current implementation context, not a permanent block on the selected workflow.
- A load that failed never draws as empty: its loader returns `null`, not `[]`, and the page shows
  `lib/components/load-problem/load-problem.svelte` (what couldn't load, nothing was changed, Try again).
- Styles, colours, fonts, icons and the default sharing card come from `@unset-sh/brand`. Preserve the checked
  `/sharing/unset.png` copy. Avoid token forks, runtime asset CDNs and another behaviour library.

## Privacy, sessions and accessibility

- Public metadata, canonicals, robots and sitemap follow the explicit search policy. Staging stays unlisted;
  private views must not leak through SSR, metadata, caches or sharing images.
- Runtime validation complements TypeScript. API enforces authorization; hiding buttons is not permission.
  Test anonymous, wrong-user, expired/revoked-session and backend-failure paths.
- Preserve Secure/`__Host-` cookies, origin/CSRF checks, session binding and safe redirects. Do not weaken
  them for loopback browser behaviour. Trust forwarded headers only through the documented proxy boundary.
- Preserve messaging origin/session isolation and device key custody. Place adapters on server/device
  according to the capability's trust requirements.
- Target WCAG 2.2 AA: semantics, accessible names, keyboard use, visible/unobscured focus, useful form errors,
  announcements, contrast, reflow, touch targets and reduced motion. Check both themes and responsive states.
  Supplement automation with relevant manual keyboard and screen-reader checks.

## Testing and runtime

From `apps/web`, with root dependencies installed and `@unset-sh/brand` and `@unset-sh/ui` built
(`bun run --filter @unset-sh/brand build`, then `bun run --filter @unset-sh/ui build`, [packages/ui](../../packages/ui/README.md)):

```sh
bun run check   # Svelte/types, boundaries and production build
bun run test    # existing Vitest tests under Bun
bun run dev
bun run start  # Bun runs server.ts over the adapter-node build
```

- `server.ts` uses adapter-node under Bun; its name is not reason to replace it.
- Gate tests need the build. Valkey tests need their disposable service and fail rather than skip without it.
  Isolate fixtures, mocks and time-dependent behaviour; test effects rather than implementation.
- `bun run e2e` (Playwright, `e2e/`) runs four projects against `deploy/environments/chatbrowser` after its `up.sh`:
  `chat`, the chat browser test; `no-js` (`e2e/no-js/`), sign-in, pictures and the safety menu with JavaScript off; and
  `iphone` (WebKit) and `pixel` (Chromium) (`e2e/phone/`), sign-in and setup, a text card, the card editor, a community
  and the Messages box on a phone, with the missing finger drag for text-card blocks marked `test.fail` (`--project` picks one). `.github/workflows/full-stack.yml` runs them on every push to `staging` and
  nightly, never on pull requests (Alex's decision). Adding another Playwright suite needs Alex's approval.
- `.github/workflows/real-phones.yml` opens staging's signed-out pages nightly in Chrome on an Android emulator and
  Safari on an iOS Simulator (`e2e/real-phones/`, run with `bun`, not `bun run e2e`); screenshots are its artifacts.
- Build from the root with `docker build -f apps/web/Dockerfile .` when needed. Verify configuration, health,
  forwarded-header handling and graceful shutdown changes; update human running guides.

Complete UI work only after the affected Svelte analysis, type/build checks and relevant tests pass, and
the changed interaction has been checked in both themes with keyboard/focus and responsive states. State
which browser/manual checks were performed and which remain unverified. For auth-sensitive work, include
the denied/backend-unavailable behaviour; a successful screen render is insufficient.
