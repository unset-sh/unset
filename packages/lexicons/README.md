# @unset-sh/lexicons

The `sh.unset.*` lexicons as code for the apps in this workspace. The lexicons themselves are owned by
[unset-sh/lexicons](https://github.com/unset-sh/lexicons); this package holds a pinned copy and the code generated
from it.

```ts
import { fromJson, sh } from "@unset-sh/lexicons";

const result = sh.unset.profile.$safeParse(fromJson(recordFromThePds));
const record = sh.unset.profile.$build({ displayName: "Alice" });
type Profile = sh.unset.profile.Main;
```

- `lexicons/sh/unset/<name>.json`: the copies, laid out by NSID, byte for byte as in the lexicons repository at the
  commit `source.json` records (with the MIT licence they carry). `scripts/copies.test.ts` checks the hashes.
- `src/generated/`: types and validators written by `@atproto/lex-builder`, the generator behind `lex build`
  (<https://www.npmjs.com/package/@atproto/lex>). They import only `@atproto/lex-schema` at run time.
- `types/`: declarations for `src/`, which other workspaces type-check against (see `scripts/generate.ts` for why).
- `src/index.ts`: the one entry point, plus `fromJson` for records that arrive as JSON.

Only this package imports `@atproto/lex-*` (the root `.dependency-cruiser.cjs`).

## Taking a new lexicon version

1. Copy the files from `lexicons/` in unset-sh/lexicons at a commit on `main` into `lexicons/` here, keeping the path.
2. Update `commit`, `copied` and each file's `sha256` in `source.json`.
3. Run `bun run generate` and commit what changed. `bun run check` fails while the generated code is out of date.

Once the lexicons are published to the network, the copy can come from `lex install` with CIDs in `lexicons.json`
instead, checked by `lex install --ci`.
