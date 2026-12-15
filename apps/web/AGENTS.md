# Web instructions

Apply the root [AGENTS.md](../../AGENTS.md). This app owns SvelteKit pages, SSR, sessions, screens,
browser/device integrations and its image. API owns product operations, brand owns the visual contract,
and `deploy/` owns topology and selected releases.

Use `design-system-engineer` for shared component or visual-contract work and `browser-qa` for acceptance checks.
`web-engineer` owns routes, load functions, form actions, hooks, web sessions and the backend adapter;
`svelte-file-editor` handles assigned component edits. Follow the
[specialist guide](../../.agents/specialists/README.md); one writer per file. Load the skills in [skills and tools by task](docs/skills-and-tools.md) before the work, as the root says. For any
`.svelte`, `.svelte.ts` or `.svelte.js` file, use [svelte-code-writer](../../.agents/skills/svelte-code-writer/SKILL.md)
and [svelte-core-bestpractices](../../.agents/skills/svelte-core-bestpractices/SKILL.md).

## Svelte and component ownership

- Use installed Svelte 5 and SvelteKit 3 APIs and version-matched documentation. Prefer framework routing, forms, load
  functions, state and error handling. Explain substantial custom integration before replacing defaults.
- Configure SvelteKit in `vite.config.ts`. Source layout and import rules: [README](README.md#what-it-is-built-with).
- Routes decode requests and present results; each route's gate policy is its row in `src/lib/server/http/routes.ts`.
  Only the backend adapter calls API. Never ship private API adapters, database clients or server secrets to browsers.
- Consume `@unset-sh/api/app` as a type-only workspace contract. Map every declared problem code in the backend
  adapter and keep exhaustive checks.
- Preserve shadcn-svelte's keyboard, selection and filtering behaviour. Styles, colours, fonts, icons and the default
  sharing card come from `@unset-sh/brand`; update component sources, provenance and checks together.

## Privacy, sessions and accessibility

- Public metadata, canonicals, robots and sitemap follow the explicit search policy. Staging stays unlisted; private
  views must not leak through SSR, metadata, caches or sharing images.
- Runtime validation complements TypeScript. API enforces authorization; hiding buttons is not permission. Test
  anonymous, wrong-user, expired or revoked session and backend-failure paths.
- Preserve Secure and `__Host-` cookies, origin and CSRF checks, session binding and safe redirects. Do not weaken them
  for loopback browser behaviour. Trust forwarded headers only through the documented proxy boundary.
- Preserve messaging origin and session isolation and device key custody; place adapters on server or device by trust
  requirement.
- Target WCAG 2.2 AA: semantics, accessible names, keyboard use, visible and unobscured focus, useful form errors,
  announcements, contrast, reflow, touch targets and reduced motion. Check both themes and responsive states, with
  manual keyboard and screen-reader checks where relevant.

## Testing and runtime

With root dependencies installed and `@unset-sh/brand` then `@unset-sh/ui` built
(`bun run --filter @unset-sh/brand build`, `bun run --filter @unset-sh/ui build`), run from `apps/web`:

```sh
bun run check   # Svelte/types, boundaries and production build
bun run test    # Vitest under Bun
bun run start   # Bun runs server.ts over the adapter-node build (bun run dev for Vite)
```

- `server.ts` is adapter-node's custom server and keeps only what no hook can do ([why](docs/site/running.md)). Gate
  tests need the build. Valkey tests fail without their service. Isolate fixtures, mocks and time; test effects.
- `bun run e2e` and the real-phone run: [testing](../../docs/testing.md#web-end-to-end-projects). Another Playwright
  suite needs Alex's approval.
- Image: `docker build -f apps/web/Dockerfile .`. Verify configuration, health, forwarded-header and graceful-shutdown
  changes; update human running guides.

Complete UI work only after the Svelte analysis, type and build checks and relevant tests pass, and the changed
interaction is checked in both themes with keyboard, focus and responsive states. State which browser and manual checks
ran and which remain unverified. For auth-sensitive work include the denied and backend-unavailable behaviour.
