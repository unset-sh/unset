# Avatar package

Apply the [root instructions](../../AGENTS.md). This package owns the generated avatar `ascii-framed-v1`: a member's or
organisation's DID in, a mirrored field of symbols and the glyph layout for a circle or a square out. It is pure
TypeScript with no DOM, no renderer and no colour, so the web app, a future phone app and the rendering package can all
draw the same avatar. Brand's `data-generated-avatar` recipe owns its colours, and each consumer owns how it draws.

## Local rules

- The seed, the generator and the order of its draws are the spec. The same DID draws the same avatar everywhere, for
  good: never change v1's output. A different design is a new version prefix (`ascii-framed-v2`), and v1 stays.
- Seed from the DID, never the handle (handles change).
- No colour, clock, environment, network or randomness beyond the seeded generator. Hashing stays synchronous, so a
  server render and a client render agree.
- `src/ascii-framed.test.ts` pins fixed DIDs and checks collisions. A changed fixture is a changed spec, not a
  snapshot to accept.

## Completion checks

```sh
bun run --filter @unset-sh/avatar check
bun test packages/avatar
```
