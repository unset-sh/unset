# Web instructions

Apply the root [AGENTS.md](../../AGENTS.md). This app owns SvelteKit pages, SSR, sessions, screens,
browser/device integrations and its image. API owns product operations, brand owns the visual contract,
and `deploy/` owns topology and selected releases.

## Svelte and component ownership

- Use installed Svelte 5/SvelteKit 3 APIs and version-matched documentation. Prefer framework routing, forms,
  load functions, state and error handling. Explain substantial custom integration before replacing defaults.
- SvelteKit configuration lives in `vite.config.ts` through `sveltekit()`. Do not add `svelte.config.js`
  from older guidance. Use `#lib/...` imports with extensions, never `$lib`; route types use `./$types`.
- Routes decode requests and present results. Browser-safe code stays in `src/lib/`; server-only work in
  `src/lib/server/`. Only the backend adapter calls API. Never ship private API adapters, database clients
  or server credentials to the browser.
- Consume `@unset-sh/api/app` as a type-only workspace contract. Map every declared problem code in the
  appropriate backend adapter and preserve exhaustive checks.
- Use the official [shadcn-svelte skill](../../.agents/skills/shadcn-svelte/SKILL.md) for UI primitives,
  composition, styling and registry work. Preserve documented keyboard, selection and filtering behaviour.
  The current copies in `src/lib/components/ui/` are recorded in `source.json` with import rewrites from
  `components.json`. Brand is to be reworked around the official shadcn-svelte workflow; update component
  sources, provenance and checks together as that migration reaches web. The existing copy pipeline is
  current implementation context, not a permanent block on the selected workflow.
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

From `apps/web`, with root dependencies installed:

```sh
bun run check   # Svelte/types, boundaries and production build
bun run test    # existing Vitest tests under Bun
bun run dev
bun run start  # Bun runs server.ts over the adapter-node build
```

- Keep TypeScript 6 for compiler API consumers and the TypeScript 7 `svelte-check --tsgo` checker. This is
  intentional. `server.ts` uses adapter-node under Bun; its name is not reason to replace it.
- Gate tests need the build. Valkey tests need their disposable service and fail rather than skip without it.
  Isolate fixtures, mocks and time-dependent behaviour; test effects rather than implementation.
- Approved Playwright E2E would cover registration/authentication, restored sessions/logout, profiles,
  implemented feeds/communities, accessibility and responsive/security-sensitive flows. It complements current
  unit/integration tests and is not assumed installed.
- Build from the root with `docker build -f apps/web/Dockerfile .` when needed. Verify configuration, health,
  forwarded-header handling and graceful shutdown changes; update human running guides.
