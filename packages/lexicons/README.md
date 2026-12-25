# @unset-sh/lexicons

The `sh.unset.*` lexicons and the code generated from them, for the apps in this workspace. This is where the
lexicons are edited (Alex, 2026-11-25).

The [friendship protocol](../../docs/protocol/friendship.md) documents the implemented private handshake,
discovery, retry rules, native content audiences, and compatibility fixtures. It is not yet published.

The [portable profile protocol draft](../../docs/protocol/profile.md) describes proposed cross-application
relationships, close-friends audiences, and policy enforcement. It distinguishes the current schemas from
the proposed contract; it is not an implemented or published protocol.

```ts
import { fromJson, sh } from "@unset-sh/lexicons";

const result = sh.unset.actor.profile.$safeParse(fromJson(recordFromThePds));
const record = sh.unset.actor.profile.$build({ displayName: "Alice" });
type Profile = sh.unset.actor.profile.Main;
```

- `lexicons/sh/unset/<name>.json`: the schemas, laid out by NSID, with `lexicons.json` in this package beside
  them (the `@atproto/lex` per-package layout). The package, its generated code and the `sh.unset`
  documents are MIT (`LICENSE`; `lexicons/LICENSE` covers the documents where they are copied on their own), except
  the upstream `com.atproto` and `community.lexicon` documents below, which keep their own licence.
- `src/gen/`: git-ignored types and validators written by `lex build` (<https://www.npmjs.com/package/@atproto/lex>), with the module
  lines sorted by `scripts/sort-generated.ts`, since the builder writes them in the order the file system lists the schemas.
  A clean checkout and a second run give the same bytes (`scripts/generate.test.ts`). They import only `@atproto/lex-schema` at run time.
- `types/`: git-ignored declarations for `src/`, which other workspaces type-check against, written by `tsc -p tsconfig.types.json`. The generated
  sources assume `exactOptionalPropertyTypes` is off, which every workspace here turns on; declarations carry the same
  types without the failing call.
- `src/index.ts`: the entry point, plus `fromJson` for records that arrive as JSON, `toJson` for the way back and
  the protocol's own checks of a handle's and a TID's syntax.

No other package imports `@atproto/lex-*` (the root `.dependency-cruiser.cjs`). The API alone adds the official client,
`@atproto/lex-client`, in `apps/api/src/libs/atproto/`.

`lexicons/com/atproto/` holds the published documents our schemas refer to and the methods the API calls with a generated
type. Each is identified by the CID in `lexicons.json`; none is edited here, and each keeps its upstream licence. They sit
in `lexicons/` so `lex build` can resolve references to them, and `src/atproto.ts` exports them as
`@unset-sh/lexicons/atproto`, apart from the `sh.unset` entry point.

`lexicons/community/lexicon/` holds Lexicon Community's documents (<https://tangled.org/lexicon.community/lexicons>, MIT) on the
same terms, exported by `src/community.ts` as `@unset-sh/lexicons/community`.

To add an upstream document, run `lex install <nsid>` (`@atproto/lex`,
a dev dependency) in a copy of this folder, bring the new files and `lexicons.json` back, and record the shapes with
`bun scripts/lexicon-compat.ts --update`. In this folder itself `lex install` deletes every file in
`lexicons/` that `lexicons.json` does not list, which includes all the `sh.unset` documents, so restore them from Git
after running it (`lex install --ci` deletes them too).

## Adding or changing a lexicon

Decisions about the shape of these records are in the repository's [decision records](../../docs/decisions/README.md).

Edit `lexicons/sh/unset/<name>.json` here, then run `bun run generate`; the generated code is not committed, so commit the schema alone.

Nothing is published to the network yet. `bun run publish-network --did <did>` prints the
`com.atproto.lexicon.schema` records and the `_lexicon.<authority>` DNS TXT records (`did=<did>`) that publishing would
need; it writes nothing and makes no network call. Alex writes the records and sets the DNS. Once they resolve, a
later change switches `apps/api/src/libs/atproto/oauth/scopes.ts` to `include:sh.unset.authProfile`.

Once a lexicon is, it follows the
[Lexicon evolution rules](https://atproto.com/specs/lexicon#lexicon-evolution): a breaking change needs a new NSID.
