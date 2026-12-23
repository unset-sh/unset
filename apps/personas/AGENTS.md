# Personas

Apply the [root instructions](../../AGENTS.md). This app is one simulated member's container on staging: the persona
in `src/personas/` named by `PERSONAS_PERSONA` has a phone and a computer here, each its own Chromium profile, and
their Grok Bot (in the Grok Bot app) visits unset through this container's MCP tools at `/mcp`, reading each page's
accessibility outline. The diary the Bot writes at the end of a visit becomes the persona's memory. What they find
lands as bug reports and a daily digest. Alex asked for it on 2026-12-14 (thread "Create Grok-driven tester
personas") and approved a four-persona pilot; [docs/personas.md](docs/personas.md) explains how it works and runs.

Use `test-engineer` for its tests and `platform-engineer` for its image and Compose service, through the
[specialist guide](../../.agents/specialists/README.md).

## Local rules

- Staging only. Every origin and allowed host must carry a `staging` label (`src/guard.ts`); the service refuses to
  start otherwise, and each browser aborts requests to any other host. Never add a production host or a way around it.
- The model never sees a secret: sign-in is scripted (`src/sign-in.ts`), the recovery key is filled by a tool on the
  Messages site's own origin alone, and `src/redact.ts` strips password and key values from what the persona reads.
  Never send a password, key, token or the vault's contents in a tool answer, log or report.
- `/mcp` answers only the persona's own bearer token (`PERSONAS_MCP_TOKEN_FILE`), compared in constant time. One
  container serves one persona; never let one container act as another.
- It calls no Unset API and reads no database: personas act only through the pages, as members do. Account creation
  (`enroll`) is the one exception, through the staging PDS's admin XRPC.
- Personas write nothing sexual, hateful, violent or threatening, and link only to example.com. Difficult personas
  (Jordan) push on limits and safety features; they never harass.
- Each visit is bounded by its window's length and the persona's `maxSteps`, and closes by itself past either.

## Completion checks

Run `bun run check` here (types, boundaries and tests). The tests drive Chromium; where Playwright's own build is missing, set
`CHROMIUM_PATH` to a Chromium binary. After a config change, run `bun scripts/env-tables.ts` from the root.
