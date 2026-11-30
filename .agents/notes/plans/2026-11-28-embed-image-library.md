---
id: embed-image-library
type: plan
status: active
summary: One webp blob per library image, with an integer crop window shared by gallery and markdown. The API validates; it does not encode or call a PDS.
specialists: unset-architect
entity: [embed, lexicon]
provenance: self
---

# Embed image library implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the library-image, crop-window, gallery, and markdown-document lexicons, and API domain checks that keep one processed file and refuse a remote image address.

**Architecture:** `sh.unset.embed.image` is one repository record with one `image/webp` blob. A crop is an integer window on a use (`sh.unset.embed.defs#imageRef`), shared by `sh.unset.gallery` and `sh.unset.md.defs#document`. The API domain validates those values with the generated lexicon code and does not encode bytes or call a PDS. Crepe is a later plan and does not appear here.

**Tech Stack:** Lexicon 1, `@atproto/lex-builder` 0.1.20, `@unset-sh/lexicons`, Bun test in `apps/api`.

**Spec:** Decisions in this file, checked against https://atproto.com/specs/lexicon, https://atproto.com/specs/data-model, https://atproto.com/specs/record-key, and https://atproto.com/specs/repository. Upstream objects quoted from `com.atproto.repo.strongRef` (bluesky-social/atproto `a7c42cfe`) and `app.bsky.embed.defs#aspectRatio` (bluesky-social/bsky `90e5a1d0`). Reviewed by the lexicon pass `c0f944c4-c3f5-41f6-99b9-52518045aa11` and the architecture pass `41acb60c-5107-4489-a304-9be8ec7ada6e`.

## Global Constraints

- New NSIDs only. Leave every `packages/lexicons/lexicons/sh/unset/block/` file as it is.
- Nothing in this plan uploads a blob, adds an OAuth scope, writes a route, or adds `sharp`.
- These lexicons stay unpublished. Limits can still change in place while this work is in development. Publication is a later decision and is not part of this plan.
- Stored blob `accept` is `["image/webp"]` and `maxSize` is `1500000`. Writers later aim for about `1000000` bytes.
- Crop coordinates are integers on a per-axis basis of `10000`. `x` and `width` are parts of the image width; `y` and `height` are parts of the image height. `0` is the top-left.
- Closed aspects, lexicon string `enum`: `1:1`, `9:16`, `16:9`. https://atproto.com/specs/lexicon says `enum` is a closed set, so only those three validate. While the lexicon is unpublished, a fourth value is an edit to this schema.
- With pixel size `Aw` by `Ah` from the image record: `1:1` means `width * Aw == height * Ah`; `16:9` means `9 * width * Aw == 16 * height * Ah`; `9:16` means `16 * width * Aw == 9 * height * Ah`. Also `x + width <= 10000` and `y + height <= 10000`. The lexicon cannot express that cross-field rule. The domain does.
- Alt text lives on each use. An empty string means that use is decorative. The image record has no alt.
- Aspect ratio is a local two-integer copy (`minimum` 1). It is the exact pixel size of the stored file. It uses the same fields as `app.bsky.embed.defs#aspectRatio` and stays under `sh.unset` authority.
- Image uses reference `com.atproto.repo.strongRef` (`uri` format `at-uri`, `cid` format `cid`). Pull that document with `lex install`. Do not hand-copy it. The current generator only indexes `packages/lexicons/lexicons`, so the installed file has to land there, and `scripts/generate.ts` stays the generator.
- A markdown picture destination is an `at://` URI whose collection is `sh.unset.embed.image` and whose URI appears once in `images`. `http`, `https`, and `blob` destinations are refused. The same characters inside fenced code or inline code stay in the string.
- Record keys for the image and the gallery are `tid` (https://atproto.com/specs/record-key). `createdAt` is required because a TID is not a clock.
- `sh.unset.md.defs#document` is an object, embedded later in a parent record. It is not a repository record.

## Review Focus

- A crop object that also carries a blob is ignored by lexicon validation. The domain must return a crop with only `aspect`, `x`, `y`, `width`, and `height`. Tested in Task 2.
- An `https` image destination is a legal lexicon string. The domain refuses it, including `blob:`, and still accepts the same text inside a fence. Tested in Task 3.
- A window that fails the integer proportion is not stored. A reader of an already-stored bad window gets the full frame. Tested in Task 2.
- A strong ref whose record is missing shows nothing. This plan has no reader route; Task 2's `acceptedCrop` returns the window or no window, and the missing-record case stays with the caller.
- Float coordinates fail the lexicon integer type. Tested in Task 2.

---

### Task 1: Lexicons

**Files:**
- Create: `packages/lexicons/lexicons.json` (written by `lex install`)
- Create: `packages/lexicons/lexicons/com/atproto/repo/strongRef.json` (written by `lex install`, not by hand)
- Create: `packages/lexicons/lexicons/sh/unset/embed/defs.json`
- Create: `packages/lexicons/lexicons/sh/unset/embed/image.json`
- Create: `packages/lexicons/lexicons/sh/unset/gallery.json`
- Create: `packages/lexicons/lexicons/sh/unset/md/defs.json`
- Modify: `packages/lexicons/README.md` (one provenance paragraph)
- Modify: `packages/lexicons/src/generated/` and `packages/lexicons/types/` via `bun run generate`
- Test: `packages/lexicons` `bun run check`

**Interfaces:**
- Consumes: nothing
- Produces: `sh.unset.embed.image`, `sh.unset.embed.defs` (`aspectRatio`, `crop`, `imageRef`), `sh.unset.gallery`, `sh.unset.md.defs#document`, and the installed `com.atproto.repo.strongRef`. Apps keep importing `{ fromJson, sh }` from `@unset-sh/lexicons`. Do not re-export `com`.

- [ ] **Step 1: Pull `com.atproto.repo.strongRef` with `lex install`**

Add `@atproto/lex` as a devDependency of `packages/lexicons`. Pin the newest release that is at least seven days old and that depends on `@atproto/lex-schema` 0.2.11, the version this package already uses. From `packages/lexicons`, run `lex install com.atproto.repo.strongRef`. That command fetches the published document and writes `lexicons.json` (NSID, source, CID) plus `lexicons/com/atproto/repo/strongRef.json`. Commit both. Do not edit the JSON. If the command fails, stop; do not paste a copy from GitHub.

In `packages/lexicons/README.md`, state that `com.atproto.repo.strongRef.json` is the document `lex install` fetched, identified by the CID in `lexicons.json`, and that `lexicons/LICENSE` covers the `sh.unset` documents only. Keep `scripts/generate.ts` as the code generator. The install exists so the directory indexer can see the upstream document.

- [ ] **Step 2: Write the four `sh.unset` documents**

`sh.unset.embed.defs`: objects `aspectRatio` (required `width`, `height`, integers minimum 1, description says exact pixels of the stored file), `crop` (required `aspect` enum `1:1` | `9:16` | `16:9`, `x` and `y` integers 0–9999, `width` and `height` integers 1–10000), `imageRef` (required `image` ref `com.atproto.repo.strongRef` and `alt` string maxGraphemes 2000, maxLength 6000; optional `crop` ref `#crop`). Descriptions state the proportion rule, that a failed window means the full frame, and that a missing image record shows nothing.

`sh.unset.embed.image`: record, key `tid`, required `image` (blob, accept `image/webp`, maxSize 1500000), `aspectRatio` ref `sh.unset.embed.defs#aspectRatio`, `createdAt` datetime.

`sh.unset.gallery`: record, key `tid`, required `images` (array maxLength 100 of `#imageRef`) and `createdAt`; optional `title` (maxGraphemes 100, maxLength 1000).

`sh.unset.md.defs`: object `document`, required `text` (maxGraphemes 20000, maxLength 80000); optional `images` (array maxLength 100 of `sh.unset.embed.defs#imageRef`). Description: CommonMark, readers may honor GFM tables, task lists, and strikethrough; no raw HTML; a picture destination is an `at://` URI equal to `images[].image.uri`; no http(s) image address; table borders, column widths, paragraph alignment, and line fingerprints are not fields.

- [ ] **Step 3: Generate and check**

Run from `packages/lexicons`: `bun run generate` then `bun run check`.
Expected: check exits 0. `src/index.ts` still exports only `sh` and `fromJson`.

- [ ] **Step 4: Commit**

```bash
git add packages/lexicons
git commit -m "$(cat <<'EOF'
Add library image, gallery, and markdown document lexicons.

EOF
)"
```

### Task 2: Crop and image-record rules

**Files:**
- Create: `apps/api/src/domains/image/image.ts`
- Test: `apps/api/src/domains/image/image.test.ts`

**Interfaces:**
- Consumes: generated `sh.unset.embed.image` and `sh.unset.embed.defs` through `{ fromJson, sh }`
- Produces:
  - `export function acceptedCrop(pixels: { width: number; height: number }, crop: { aspect: "1:1" | "9:16" | "16:9"; x: number; y: number; width: number; height: number }): typeof crop | undefined`
  - `export function parseCrop(raw: unknown): { ok: true; crop: Crop } | { ok: false; code: "crop_invalid" }` where `Crop` is the five fields only
  - `export function parseImageRecord(raw: unknown): { ok: true; record: sh.unset.embed.image.Main } | { ok: false; code: "record_invalid" }`

`acceptedCrop` returns the same object when the basis and the proportion hold, and `undefined` when they do not. `parseCrop` runs the generated crop validator via `fromJson` and copies the five fields. `parseImageRecord` runs the generated record validator via `fromJson`.

- [ ] **Step 1: Write the failing test**

In `image.test.ts`, with `bun:test`:

- `acceptedCrop({ width: 1920, height: 1080 }, { aspect: "1:1", x: 2187, y: 0, width: 5625, height: 10000 })` equals that crop (`5625 * 1920 == 10000 * 1080`).
- The same pixels with `{ aspect: "16:9", x: 0, y: 0, width: 10000, height: 10000 }` equals that crop.
- `{ aspect: "1:1", x: 0, y: 0, width: 10000, height: 10000 }` on those pixels returns `undefined`.
- `parseCrop` of a valid crop plus an extra `image` blob returns `ok: true` and the result has no `image` key.
- `parseCrop({ aspect: "1:1", x: 0, y: 0, width: 0.5, height: 10000 })` returns `crop_invalid`.
- `parseImageRecord` of a record with `mimeType: "image/webp"`, `size: 820000`, `aspectRatio: { width: 1920, height: 1080 }`, and a datetime succeeds.
- The same record with `size: 1500001` returns `record_invalid`.
- The same record with `mimeType: "image/jpeg"` returns `record_invalid`.

Use the blob shape `{ $type: "blob", ref: { $link: "<cid>" }, mimeType, size }` and `$type: "sh.unset.embed.image"`. Any CID string the generated `cid` format accepts is fine; take one from an existing test in this repo if the format check is strict.

- [ ] **Step 2: Run the test and confirm it fails**

Run: `bun test src/domains/image/image.test.ts` from `apps/api`.
Expected: fail because the module does not exist.

- [ ] **Step 3: Implement the three functions in `image.ts`**

Use the generated schemas. Copy crop fields by name. Do not import an image library.

- [ ] **Step 4: Run the test and confirm it passes**

Run: `bun test src/domains/image/image.test.ts` from `apps/api`.
Expected: pass.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/domains/image
git commit -m "$(cat <<'EOF'
Check library image records and crop windows in the domain.

EOF
)"
```

### Task 3: Gallery and document addresses

**Files:**
- Create: `apps/api/src/domains/image/document.ts`
- Test: `apps/api/src/domains/image/document.test.ts`

**Interfaces:**
- Consumes: `parseCrop` from `./image.ts`; generated gallery and `sh.unset.md.defs`
- Produces:
  - `export function markdownImageDestinations(text: string): readonly string[]`
  - `export function parseGallery(raw: unknown): { ok: true; gallery: Gallery } | { ok: false; code: "gallery_invalid" | "image_repeat" }`
  - `export function parseDocument(raw: unknown): { ok: true; document: Document } | { ok: false; code: "document_invalid" | "image_address" | "image_repeat" }`

`Gallery` and `Document` contain only lexicon fields. Each `imageRef` is the strong ref, `alt`, and crop when `parseCrop` succeeded. A crop that fails `parseCrop` fails the parent parse.

`markdownImageDestinations` returns image destinations in order. It includes `![alt](url)` and `![alt](url "title")`. It skips fenced code opened by a line of three or more backticks, and it skips inline code spans.

- [ ] **Step 1: Write the failing test**

- Destination `https://example.com/shore.webp` from `![shore](https://example.com/shore.webp)` is returned. The same text inside a ``` fence is not. `` `![shore](https://example.com/shore.webp)` `` is not. `[shore](https://example.com/shore.webp)` is not.
- `parseDocument` with that https image and an otherwise valid `images` entry returns `image_address`.
- `parseDocument` with text `![shore](at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/sh.unset.embed.image/3jzfcijpj2z2a)` and one matching `imageRef` returns `ok: true`.
- The same text with a `blob:` destination returns `image_address`.
- An `at://` destination whose collection is `sh.unset.actor.profile` returns `image_address`.
- Two `imageRef`s with the same `uri` returns `image_repeat`.
- A document that also has `lineFingerprint` returns `ok: true` and the result has no `lineFingerprint`.
- A fenced code block that contains an https image, and no image syntax outside it, with `images` omitted, returns `ok: true`.
- `parseGallery` with two entries of one uri returns `image_repeat`. A gallery with one valid `imageRef` and a title returns `ok: true`.

Build the valid `imageRef` as `{ image: { uri, cid }, alt: "A shoreline at dusk" }` with no crop. Add one case with the 1:1 crop from Task 2.

- [ ] **Step 2: Run the test and confirm it fails**

Run: `bun test src/domains/image/document.test.ts` from `apps/api`.
Expected: fail because the module does not exist.

- [ ] **Step 3: Implement `document.ts`**

Validate with the generated schemas, then apply the address and duplicate-uri rules. Copy known fields so an extra property is not returned.

- [ ] **Step 4: Run the test and confirm it passes**

Run: `bun test src/domains/image/document.test.ts` from `apps/api`.
Expected: pass.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/domains/image/document.ts apps/api/src/domains/image/document.test.ts
git commit -m "$(cat <<'EOF'
Refuse remote markdown image addresses on a document.

EOF
)"
```

## Current lexicons this plan reworks

Nothing here is published, so these documents change in place. Do not add a second card NSID beside the old one.

| Current | What is wrong for this design | Change |
| --- | --- | --- |
| `sh.unset.actor.card` | The description says the card belongs to a profile page. A community page could not list it without lying about the type. `content` is a union of `sh.unset.block.*`. | Rename to `sh.unset.card` (record, `tid`). Same `width`, `surface`, and `createdAt`. `content` text arm becomes `sh.unset.md.defs#document`. A picture arm uses `sh.unset.embed.defs#imageRef` (the strong ref, alt, and optional crop). A gallery arm is an ordered list of those uses, or one strong ref to `sh.unset.gallery`. |
| `sh.unset.actor.page` | Right parent for the profile: ordered card refs and `visibility`, key `self` for the main page. `cardRef` names `sh.unset.actor.card`. | Keep the record. Point `cardRef` at `sh.unset.card`. The profile page is one parent. Another account page is another record key of this same collection. |
| `sh.unset.block.text` | Markdown plus SHA-256 line fingerprints for table borders and paragraph alignment. | Stop using it. The document string replaces it. Fingerprints are not copied across. |
| `sh.unset.block.defs#image`, `sh.unset.block.gallery`, `showcase` `image` | The blob lives on the card or the showcase item. A second crop would be a second file. | Stop using the blob. A picture on a card or a showcase item is an `imageRef`. |
| `sh.unset.block.links`, `sh.unset.block.buttons` | No picture bytes. Useful card bodies. | Keep the shapes. Move them off the `actor.card` union onto `sh.unset.card` when that record is renamed. |
| Community page | No record yet. | Do not add one in this plan. When a community exists, its page record holds the same ordered card refs. It does not get its own card type. |

`sh.unset.actor.profile` stays the name, description, and avatar blob. This plan does not add place, website, or cards onto it.

## Out of this plan

Encoding, metadata stripping, and PDS `uploadBlob` are the next slice. When that slice is approved, the reference encoder is sharp 0.35.5 (Apache-2.0, published 2026-09-27, outside the seven-day age; not the 0.35.6 release candidate). It belongs in an API adapter, not in `domains/`. Official behavior to follow: `rotate()` with no angle applies EXIF orientation and removes that tag; WebP output drops EXIF, ICC, XMP, and IPTC unless `keepMetadata()` or `withMetadata()` is called, and those two methods stay unused. Re-check the registry on the day it is installed. That slice is not started from this plan.
