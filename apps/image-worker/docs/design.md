# image-worker design notes

## Conversion (`src/convert.ts`)

One uploaded picture becomes the file a library image holds (`sh.unset.embed.image`: one `image/webp` blob of at most
1,500,000 bytes, and its pixel size). sharp decodes it under a pixel cap, turns it upright from its orientation tag,
fits it inside 2560 px without enlarging it, converts it to sRGB and writes WebP, which carries no metadata unless
asked to (`keepMetadata`, never called here). Only JPEG, PNG, WebP and AVIF are read: every other libvips loader is
blocked (`sharp.block`), so GIF, TIFF, SVG, PDF, RAW and HEIC never reach a decoder. The output follows our lexicon,
not a JPEG main version.

An animated picture is refused (`animated`): an APNG by its `acTL` chunk before the image data and an AVIF sequence by
its `avis` brand (`src/header.ts`), both before any decoder sees them.

## Memory

The service has 1 GiB, and going over it kills a process, possibly another member's. Peaks of the whole container,
measured without swap on the built image (arm64, sharp 0.35.5, libvips 8.18.7):

| AVIF, 4:4:4, alpha, 10 or 12 bit | 20 MP  | 25 MP  | 30 MP  | 32 MP  | 35 MP  | 40 MP  |
| -------------------------------- | ------ | ------ | ------ | ------ | ------ | ------ |
| Peak                             | 528 MB | 648 MB | 774 MB | 825 MB | 901 MB | killed |

So an AVIF may have at most 30 megapixels, which leaves a quarter of the limit free; the other formats may have 70.
`decodeBytes` (`src/convert.ts`) estimates from the header what decoding will take. A picture above 400 MB runs alone
and two below it may run side by side, at a measured peak under 800 MB either way. The job asks the parent for its
places over IPC once it has read the header (`src/places.ts`); the wait counts against its time limit, and a job that
never got them is answered `busy`. Measure again when sharp or libvips changes.

## Perceptual hash (`src/pdq.ts`)

Each converted file also gets its PDQ hash (Meta's perceptual hash, the format known-abuse hash lists use), answered in
the `picture-pdq` header as 64 hex characters with its quality score (0 to 100) in `picture-pdq-quality`. It is taken
from the stored WebP itself, shrunk to 512 px as the reference hasher does, so the API matches the very pixels a picture
shows (domains/image in the API). The port follows the reference Python hasher in `facebook/ThreatExchange`
(`pdq/python/pdqhashing`) and agrees with it bit for bit; `src/pdq.test.ts` keeps a known answer. The worker only
hashes: it holds no hash list and judges nothing.

The hash is taken in a second child process (`src/hash-job.ts`), apart from the one that decoded the upload: it is sent
only the converted WebP, refuses anything that does not start as a RIFF/WEBP file, and allows libvips no loader but
WebP's (`src/loaders.ts`), so the hasher never reads the member's original bytes.

## One process per job (`src/job.ts`, `src/hash-job.ts`)

Each conversion, and then its hash, runs in its own process, so a decoder that crashes, hangs or is exploited takes only that process and
the bytes it was sent. The parent starts it with `Bun.spawn`: an empty environment, a time limit after which it is
killed (20 s for the conversion, 5 s for the hash, so both fit the API's 30 s), and Bun's IPC channel with structured clone (`advanced` serialization), which carries the bytes in and the
result out with no format of our own.

The server and both jobs mark themselves non-dumpable (`src/seal.ts`, `prctl`), so a job cannot open the memory or the
environment of the server or of another job. A job still runs as the server's user, so one that is taken over can read
the TLS key from its mounted file, and can reach a job in the moment between its start and its sealing.

## Listening (`src/listen.ts`)

Every service hop is mutual TLS, so the worker answers only a caller whose certificate verifies against
`INTERNAL_TLS_CLIENT_CA`, as the API's own server does (`requestCert` asks for the certificate; `rejectUnauthorized`
refuses one that does not verify). The three files come from deployment as `<KEY>_FILE` paths, all or none; none is
allowed only when `UNSET_ENV` is dev or test, and then the worker listens on loopback only. Any other mix refuses to
start. The image's health check uses a plain loopback probe.
