# chat

Apply the [root instructions](../../AGENTS.md) and, for Svelte and styling, [web's](../web/AGENTS.md) Svelte 5,
shadcn-svelte and WCAG 2.2 AA rules. This app is the chat page that unset.cc's door serves (private chat plan, Alex,
2026-12-02, after old ADRs 0095 to 0115 in `Undefined6799/unset`): one static Vite + Svelte 5 page, no SvelteKit, that
redeems the door's ticket, holds the session in memory only, and runs matrix-js-sdk's end-to-end encryption in the
browser. It is also the box unset.sh frames at `/?dock`.

Use `svelte-file-editor` for its screens, `web-designer` for their design and accessibility review, and
`code-security-reviewer` for any change to what it trusts, through the [specialist guide](../../.agents/specialists/README.md).

## Local rules

- `matrix-js-sdk` is imported only in `src/matrix/`; `src/domain/` imports nothing outside itself
  (`.dependency-cruiser.cjs`, fixture in `scripts/`). Screens see only `domain/` types.
- The client runs `OnlySignedDevicesIsolationMode`: a browser not cross-signed by the recovery key is locked and shows
  no messages. Never `AllDevicesIsolationMode`, and no dehydrated device.
- Rooms are made only as `{preset: "trusted_private_chat", is_direct: true, invite: [one]}`. Nothing but the
  request's one intro (`INTRO_MAX`) is sent before both people have joined.
- The token, lock key, ticket and recovery key live in page memory only: never web storage, a cookie, IndexedDB other
  than the SDK's own key store, the URL or a log. Stores are named `unset-chat:<chat id>`.
- The box posts to and takes messages from `WEB_ORIGIN` only, which the door writes into the page (`domain/dock.ts`).
- The page's CSP has no inline script or style: no `style=` attributes, no `{@html}`, no component that sets inline
  styles. Its shadcn-svelte components come from `@unset-sh/ui` ([packages/ui](../../packages/ui/AGENTS.md)), and
  `src/app.css` names each one it imports with `@source`.

## Completion checks

Build `@unset-sh/brand` and `@unset-sh/ui` first (`bun run --filter @unset-sh/brand build`, then `bun run --filter @unset-sh/ui build`), then run `bun run check` here (svelte-check,
boundaries, tests and the build). An axe run of the built page needs a browser and the door; the end-to-end test
against Synapse checks the flows.
