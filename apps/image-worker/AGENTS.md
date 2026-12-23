# Image worker

Apply the [root instructions](../../AGENTS.md). This app turns one uploaded picture into the file an
`sh.unset.embed.image` library record holds: a WebP of at most 1,500,000 bytes, longest side 2560 px, sRGB, upright,
with no metadata. Alex chose a separate worker on 2026-12-01 (thread "Upload profile pictures to the PDS"), so a
decoder exploit never runs beside the API's keys, database roles or sessions; old ADR 0070 (`Undefined6799/unset`,
accepted 2026-11-20) set the limits. It stays an isolated process without secrets or network
([0013](../../docs/decisions/0013-background-work-runs-inside-the-api.md)).

Use `platform-engineer` for its image and Compose service, `code-security-reviewer` for the decoding boundary and
`test-engineer` for its tests, through the [specialist guide](../../.agents/specialists/README.md).

## Local rules

- It holds only its own TLS identity: no database role, store key, session or other secret. Never add one. It answers
  only over mutual TLS (`src/listen.ts`; plain loopback HTTP in dev and test alone), and its only caller is the API,
  on an internal network with no route out (`deploy/services/unset/compose.yaml`).
- sharp is imported only in `src/convert.ts`, `src/hash.ts` and `src/loaders.ts`. Every libvips loader stays blocked
  except JPEG, PNG, WebP and the HEIF loader for AVIF; HEIC is refused before decoding. The hash process allows WebP
  alone. Widening the list is a security change: ask first.
- Animated pictures and pixel counts are judged from the header, never from libvips' error text.
- Each conversion runs in its own process (`src/job.ts`) with an empty environment, killed after its time limit or
  when the caller goes away. One converts at a time and one more may wait (`src/turn.ts`); the next gets `busy`.
  Each process seals its memory, and a job can start no process (`src/seal.ts`). Measure before raising a pixel limit or running two at once
  ([docs/design.md](docs/design.md#memory)).
- Each answer carries the output's PDQ hash (`src/pdq.ts`, `picture-pdq` and `picture-pdq-quality` headers), taken
  in its own process (`src/hash-job.ts`) from the WebP alone. The worker never holds a hash list or decides a match:
  the API does.
- The output must fit `sh.unset.embed.image`: change the limits with the lexicon, never past it.

## Completion checks

Run `bun run check` here (types, boundaries and tests). After a Dockerfile or dependency change, build the image from the
repository root (`docker build -f apps/image-worker/Dockerfile .`) and run the
`deploy/test/image-worker` tests ([testing](../../docs/testing.md)).
