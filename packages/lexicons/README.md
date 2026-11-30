# @unset-sh/lexicons

The `sh.unset.*` lexicons and the code generated from them, for the apps in this workspace.

```ts
import { fromJson, sh } from "@unset-sh/lexicons";

const result = sh.unset.profile.$safeParse(fromJson(recordFromThePds));
const record = sh.unset.profile.$build({ displayName: "Alice" });
type Profile = sh.unset.profile.Main;
```

- `lexicons/sh/unset/<name>.json`: the schemas, laid out by NSID. The lexicon files keep the MIT licence they carry.
- `src/generated/`: types and validators written by `@atproto/lex-builder`, the generator behind `lex build`
  (<https://www.npmjs.com/package/@atproto/lex>). They import only `@atproto/lex-schema` at run time.
- `types/`: declarations for `src/`, which other workspaces type-check against (see `scripts/generate.ts` for why).
- `src/index.ts`: the one entry point, plus `fromJson` for records that arrive as JSON.

Only this package imports `@atproto/lex-*` (the root `.dependency-cruiser.cjs`).

## Adding or changing a lexicon

Edit `lexicons/sh/unset/<name>.json`, then run `bun run generate` and commit the schema and the generated code
together. `bun run check` fails while the generated code is out of date.
