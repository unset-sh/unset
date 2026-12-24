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

The service has 1 GiB and no swap, and going over it kills a process. So one conversion runs at a time, hash included,
and one more may wait (`src/turn.ts`): two large pictures decoding together were killed for memory, and what a picture
needs cannot be read reliably from its header. The CPU limit is half a core, so two at once would not finish more
pictures anyway. A small picture behind a large one waits for it. Waiting counts against the job's 20 s: one that
cannot start, or runs out of time after waiting, is answered `busy`.

Those two places are for uploads. The API marks a picture somebody only reads, another server's avatar, with the
`picture-reading` header. The worker takes one of these at a time, only while no upload is there, gives it 5 seconds,
and ends its process when an upload arrives, answering `busy`; the upload starts once that process is gone, so memory
holds one conversion as before.

Peaks of the whole container on the built image, without swap (arm64, sharp 0.35.5, libvips 8.18.7):

| Picture                                                     | Peak           |
| ----------------------------------------------------------- | -------------- |
| AVIF 4:4:4, alpha, 10 or 12 bit, 20 / 25 / 30 MP, one image | 528/648/774 MB |
| The same as a grid of tiles, 25 MP (1 to 100 tiles)         | up to 800 MB   |
| The same as a grid of two tiles, 30 MP                      | 930 MB         |
| Interlaced 16-bit PNG with alpha, detailed, 70 MP           | 806 MB         |
| Progressive CMYK JPEG, 70 MP                                | 660 MB         |
| Lossless WebP with alpha, detailed, 70 MP                   | up to 615 MB   |
| The worst of these with another upload of 30 MB waiting     | 822 MB         |

So an AVIF may have at most 25 megapixels, which keeps about a fifth of the limit free for every kind measured; the
other formats may have 70. Some of the largest AVIF grids do not finish within the time limit on half a core and are
answered `failed`. Measure again when sharp or libvips changes.

With the API in front, six members each sending a 70 megapixel JPEG of about 30 MB at once, until every one is a draft,
took the API to between 542 and 614 MB of its 1 GiB and this service to between 248 and 304 MB (five runs, arm64, both under
staging's limits without swap). About 155 MB of the API's share is there without uploads, and one such picture takes it to
270 MB. The API converts two at a time (`UPLOADS_AT_ONCE`).
`deploy/test/image-worker/uploads.test.ts` repeats it and fails above 85% of either limit.

## Perceptual hash (`src/pdq.ts`)

Each converted file also gets its PDQ hashes (Meta's perceptual hash, the format known-abuse hash lists use), answered in
the `picture-pdq` header as 64 hex characters each, with their quality scores (0 to 100) in `picture-pdq-quality` in the
same order. The first is of the stored colours, transparency left out, as a list's own hashes are made. A file with
transparency has three more, as it shows on white, on black and on middle grey. The hash itself does not depend on contrast but the
quality does, so a hash of quality under 50 is given the quality it has with the contrast stretched to the full range;
a picture of nearly one shade stays at 0. They are taken
from the stored WebP itself, shrunk to 512 px as the reference hasher does, so the API matches the very pixels a picture
shows (modules/image in the API). The port follows the reference Python hasher in `facebook/ThreatExchange`
(`pdq/python/pdqhashing`) and agrees with it bit for bit; `src/pdq.test.ts` keeps a known answer. The worker only
hashes: it holds no hash list and judges nothing.

The hash is taken in a second child process (`src/hash-job.ts`), apart from the one that decoded the upload: it is sent
only the converted WebP, refuses anything that does not start as a RIFF/WEBP file, and allows libvips no loader but
WebP's (`src/loaders.ts`), so the hasher never reads the member's original bytes.

## One process per job (`src/job.ts`, `src/hash-job.ts`)

Each conversion, and then its hash, runs in its own process, so a decoder that crashes or hangs takes only that
process. When the caller goes away (the request's signal), the process is ended and a waiting job leaves the queue. The parent starts it with `Bun.spawn`: an empty environment, a time limit after which it is
killed (20 s for the conversion, 5 s for the hash, so both fit the API's 30 s), and Bun's IPC channel with structured clone (`advanced` serialization), which carries the bytes in and the
result out with no format of our own.

The processes are not separate containers. They share the container's memory limit, its user, its network and every
mounted file, the TLS key among them, so a job taken over by a hostile picture can read that key, reach what the server
reaches and end the other processes. What it cannot do is open the server's or another job's memory or environment:
each marks itself non-dumpable when it starts (`src/seal.ts`, `prctl`). That holds from the call on, so a process is
open for the moment between its start and its sealing. In that moment only the host stands in the way:
keep its `kernel.yama.ptrace_scope` at 1 or more, which lets nobody but a parent open a process.

Nor can it leave anything behind. The parent ends the job's process and no other, so before a job is given a picture it
gives up starting processes and programs for good (`src/seal.ts`, a [seccomp filter](https://docs.kernel.org/userspace-api/seccomp_filter.html)).
New threads stay allowed, because sharp needs them. If the filter cannot be set, the job fails and the picture is refused.
Killing what a job started would not do: a process that keeps starting others can outrun it.

## Stopping (`src/worker.ts`)

On SIGTERM the worker takes no more pictures and finishes the ones it has, waiting ones included. It has 26 seconds, one
more than a conversion and its hash may take together.

## Listening (`src/listen.ts`)

Every service hop is mutual TLS, so the worker answers only a caller whose certificate verifies against
`INTERNAL_TLS_CLIENT_CA`, as the API's own server does (`requestCert` asks for the certificate; `rejectUnauthorized`
refuses one that does not verify). The three files come from deployment as `<KEY>_FILE` paths, all or none; none is
allowed only when `UNSET_ENV` is dev or test, and then the worker listens on loopback only. Any other mix refuses to
start. The image's health check uses a plain loopback probe.
