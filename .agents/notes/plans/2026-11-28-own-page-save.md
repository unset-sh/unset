# Own-page markdown save implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On `/me/@actor`, save the markdown the member changed in Crepe back to their own `sh.unset.card` records.

**Architecture:** The old owner page (`undefined6799/unset`, `interfaces/web/src/routes/[did=did]/card-writes.server.ts` and `apps/web/lib/profile/save-all.ts`) edits cards where they stand and posts one Save of only the cards that changed, each with the version the editor opened. The PDS write is compare-and-swap, so a change made elsewhere is a conflict and is not overwritten. This slice keeps that shape and drops everything else the old writer did. Web posts the changed texts to the API. The API writes each card in the member's repo with the member's session, swapping on the CID the editor opened (ruling point 1; the existing record store swaps on a fresh read). The public page stays a read. Crepe stays behind the text card.

**Tech Stack:** SvelteKit 3 actions, Elysia 2, the PDS `putRecord` compare-and-swap on the editor's CID (ruling point 1), `parseDocument` in `apps/api/src/domains/image/document.ts`.

**Spec:** `sh.unset.card` content `sh.unset.md.defs#document`. The owner page already mounted at `apps/web/src/routes/(app)/me/@[actor]/`. Old behaviour to copy: in-place edit, one Save, version on each write, conflict leaves the draft, unchanged cards are not written. Old behaviour to leave: custom menus, pictures, links, buttons, reorder, delete, width, surface, one multi-record commit.

## Global Constraints

- Write only the member's own repo, with their session. No write reaches another DID.
- A card write swaps on the CID the owner page read. A mismatch is `conflict` and writes nothing for that card.
- Only `sh.unset.md.defs#document` cards are writable here. Pictures, links, buttons, and showcase are not in the form.
- `parseDocument` must accept the text before it is written. A browser `blob:` URL, and an `http` or `https` destination, is refused and that card is not written.
- A picture added in the editor is a file in the member's own PDS blob store. The markdown links to it with an `at://` URI of an `sh.unset.embed.image` record in that same repo. The record's `image` blob is that file. The page shows the picture by reading the blob from their PDS. It does not copy the file into Unset's storage.
- An image already listed on the document stays listed. This slice does not drop one. A new picture is added only by that link. Cropping and re-encoding stay the later intake.
- Do not write `width` or `surface`.
- Do not create, delete, or reorder cards. The empty editor on the page is not saved.
- The public route `/@actor` does not gain a form or the editor.
- Crepe is still imported only from `apps/web/src/lib/components/ui/markdown-editor/`.

## Review Focus

- The owner read today returns text only (`publicDocuments`). A save cannot swap without the card rkey and CID. Task 1 has to return those, and only to the signed-in owner.
- Two tabs can edit the same card. The second save must get `conflict`, and the text typed in that tab must stay on screen.
- A document the parser refuses must not be written, and the other changed cards in the same Save still are.
- A session that ended during Save offers sign-in without leaving the page. The drafts stay in the page.

## Architecture review ruling (2026-11-28)

Accepted with the changes below. They are already written into Tasks 1 and 2. Where this section and an older line
disagree, this section wins.

1. **Swap on the editor's CID, not a fresh read.** `saveRecord` (`apps/api/src/adapters/atproto/pds/repo-record.ts`
   lines 67-71) reads the record and swaps on the CID it just read. A stale tab would overwrite another tab's text.
   On a missing record it swaps on `null`, which creates the record. `RecordStore` (`domains/profile/store.ts`) is
   bound to one fixed address, `load` drops the CID and `save` returns no new CID. The card write takes the
   `expected` CID. A stored CID other than `expected`, or no stored record, is `conflict`, and nothing is written.
   `putRecord` uses `swapRecord: expected`, and the result carries the new CID from `putRecord`'s `data.cid`.
   Profile and page saves keep their current behaviour, and their tests stay green.
2. **Do not widen `GET /me/page`.** Its only web caller is `settings/privacy/+page.server.ts`. Adding card reads to
   it would cost that page up to 100 PDS reads, and one failed card read would break the privacy settings. The owner
   documents get their own `GET /me/page/documents` (profile `read`, the caller's own DID). That route reads with the
   member's session, not the public reader. The owner page loads from it through the web backend adapter, not from
   `publicProfile`.
3. **The Save is `PATCH /me/page/documents`**, because it changes only the cards it names (`docs/api-conventions.md`
   method table). Register both routes in `PAGE_ACCESS`. Each `rkey` matches the record-key syntax and must be a card
   `ownerCardRefs` names on the page read at Save time. Any other `rkey` is refused as `not_listed`.
4. **Refusal codes pass through.** `parseDocument` answers `document_invalid | image_address | image_repeat`. An
   `https:` picture is `image_address`, not `document_invalid`. Text that is empty after trimming is refused as
   `document_empty`: `markdownDocuments` skips blank text (`public-page.ts` line 79), so saving it would hide the
   card, which is a delete under another name.
5. **Body caps stay where they are.** The API refuses bodies over 32 KiB (`apps/api/src/server/serve.ts`
   `MAX_REQUEST_BODY_BYTES`), and one document may hold 80,000 characters. The owner route's `policy.ts` has no
   `maxBody`, so its gate refuses every POST today. Web's `BODY_CAP` is the profile form's 12,288 bytes
   (`body-cap.ts`). Give the owner route `maxBody: 24_576`, update `body-cap.ts` to name the largest route, and keep
   `body-cap.test.ts` passing. The page measures the Save before sending, as the old `save-all.ts` `cardSaveForm`
   did, and says it is too large instead of posting it. Raising the API's 32 KiB cap is out of scope. Record the
   longest text one Save can carry as a known limit of this slice.
6. **Partial failure is reported per card.** Cards are written in order, each once, and never retried. A
   `pds_unreachable`, `session_ended` or `scope_missing` stops the Save. That card and every untried card go to
   `unsaved`, and `stopped` names the reason. A write the PDS did not answer may still have landed; the next Save
   then gets `conflict` rather than overwriting. The Save runs under one budget shorter than web's request deadline
   (`REQUEST_DEADLINE_MS`, 30 s by default); a card not started inside it goes to `unsaved`. Web does not follow a
   redirect on `session_ended`, because a redirect result unmounts the page and loses the textareas. It keeps the
   drafts and shows a sign-in link.

---

### Task 1: The owner read returns each markdown card's address

**Files:**
- Modify: `apps/api/src/domains/profile/public-page.ts`
- Modify: `apps/api/src/domains/profile/public-page.test.ts`
- Modify: `apps/api/src/modules/page/model.ts`
- Modify: `apps/api/src/modules/page/service.ts`
- Modify: `apps/api/src/modules/page/index.ts` (`GET /me/page/documents`, added to `PAGE_ACCESS` as profile `read`)
- Create: a session-bound card store in `apps/api/src/adapters/atproto/pds/` that reads `sh.unset.card/<rkey>` with its CID, and its port in `apps/api/src/domains/profile/`
- Modify: `apps/api/src/main.ts`, `apps/api/internal/app.d.ts`, the page module's live contract test
- Modify: `apps/web/src/lib/server/accounts/index.ts`, `apps/web/src/lib/server/backend/accounts.ts` and its test

**Interfaces:**
- Consumes: `markdownDocuments` and the card URI check already in `public-page.ts`
- Produces: `ownerCardRefs(did, stored)` — the same URI rules as `publicCardRefs`, ignoring visibility. `GET /me/page/documents` returns `{ documents: { rkey: string; cid: string; text: string }[] }`. `GET /me/page` is unchanged.

The owner sees their markdown cards when the page is public, signed-in, owner-only, or an unknown visibility. A missing page yields `documents: []`. A card read that is `unavailable` or `failed` fails the whole read. `not_found` skips that card. The CID is the one `getRecord` returned for that card. The rkey is the last segment of the card URI.

- [ ] **Step 1: Write the failing domain test**

`ownerCardRefs` on a page whose visibility is `owner-only` still returns that page's own `sh.unset.card` URIs. A handle-form URI and a second copy of a URI are still skipped.

- [ ] **Step 2: Run it and confirm it fails**

Run from `apps/api`: `bun test src/domains/profile/public-page.test.ts`

- [ ] **Step 3: Implement `ownerCardRefs` and return the documents from `GET /me/page`**

Do not change `publicCardRefs`, `GET /me/page` or `GET /users/:actor/profile`. Regenerate `apps/api/internal/app.d.ts` with `bun run app-types`. The web visibility call keeps reading `visibility` only. The owner page load reads `GET /me/page/documents` through the backend adapter instead of `publicProfile`.

- [ ] **Step 4: Run the domain test and `bun run typecheck` in `apps/api`**

Expected: pass.

### Task 2: Save changed markdown with the CID it opened

**Files:**
- Create: `apps/api/src/domains/profile/save-document.ts`
- Create: `apps/api/src/domains/profile/save-document.test.ts`
- Modify: `apps/api/src/adapters/atproto/pds/repo-record.ts` or the Task 1 card store: a write that swaps on a caller's `expected` CID, never creates, and returns the new CID
- Modify: `apps/api/src/modules/page/index.ts`, `model.ts`, `service.ts` with `PATCH /me/page/documents` (in `PAGE_ACCESS` as profile `update`), `apps/api/src/main.ts`, `apps/api/internal/app.d.ts`, the live contract test
- Modify: `apps/web/src/lib/server/accounts/index.ts`, `apps/web/src/lib/server/backend/accounts.ts` and its test
- Modify: `apps/web/src/routes/(app)/me/@[actor]/policy.ts` (`maxBody: 24_576`) and `apps/web/src/lib/server/http/body-cap.ts`
- Modify: `apps/web/src/routes/(app)/me/@[actor]/+page.server.ts`
- Modify: `apps/web/src/routes/(app)/me/@[actor]/+page.svelte`

**Interfaces:**
- Consumes: Task 1's `{ rkey, cid, text }`, `parseDocument`, and the expected-CID card write (ruling point 1)
- Produces: `saveDocument(existing, text)` returns the next record, or refuses with `parseDocument`'s code (`document_invalid | image_address | image_repeat`), or `document_empty` for blank text. The record's `content` stays `$type: sh.unset.md.defs#document`, `images` unchanged, other card fields unchanged. `PATCH /me/page/documents` body is `{ documents: { rkey: string; cid: string; text: string }[] }` with at most 100 items, one card each and no rkey twice. The response is `{ saved: { rkey: string; cid: string }[]; conflicts: string[]; refused: { rkey: string; code: "document_invalid" | "image_address" | "image_repeat" | "document_empty" | "not_listed" }[]; unsaved: string[]; stopped?: "pds_unreachable" | "session_ended" | "scope_missing" }`.

The page posts only cards whose text differs from the text Task 1 returned, and does not post a Save larger than the route's `maxBody`. The action is `?/save`. A `conflict` names that rkey and does not change its textarea. A refused or unsaved card names that rkey and does not change its textarea. A saved card replaces its local CID with the CID the PDS returned, so the next Save swaps on the new one. A session that ended does not navigate away: the textareas stay and the page shows a sign-in link.

- [ ] **Step 1: Write the failing domain test**

`saveDocument` on a stored card whose text is `"Shore"` and whose images list one library image, given `"A day on the coast."`, returns that record with the new text and the same image. Given `"![x](https://example.com/a.webp)"`, it returns `image_address` and does not describe a record. Given `"  "`, it returns `document_empty`. Given a card that is not a markdown document, it returns `document_invalid`.

The adapter test for the expected-CID write: a stored CID other than `expected` is `conflict` and calls no `putRecord`. A missing record is `conflict` and creates nothing. A match writes with `swapRecord: expected` and returns the new CID. The route test: a wrong member, a `may()` deny and `unavailable` write nothing. An rkey the page does not list is `not_listed`. A stop on `pds_unreachable` puts that card and every later card in `unsaved`.

- [ ] **Step 2: Run it and confirm it fails**

Run from `apps/api`: `bun test src/domains/profile/save-document.test.ts`

- [ ] **Step 3: Implement the domain function, the route, and the page Save**

The route checks `may(principal, "update", ownProfile(did))` before any write, same as `PATCH /me/page`. Each write swaps on the CID the editor sent, not on a fresh read. One card's conflict or refusal does not stop the next card; a PDS or session failure does (ruling point 6). The page shows one Save button. Unchanged cards are omitted from the body. The empty editor is omitted.

- [ ] **Step 4: Run the domain test, `bun run typecheck` in `apps/api`, and `bun run typecheck` in `apps/web`**

Expected: pass.

## Out of this plan

Creating a card from the empty editor, deleting a card, reordering, pictures, and a single PDS commit across the card and the page list. Those were in the old writer. This slice only updates markdown that is already listed. The handle inside the card, and equal gutters, stay a later editor slice.

The implementer must not widen this slice. It does not:

- change `GET /me/page`, `publicCardRefs`, `GET /users/:actor/profile` or `/@actor`;
- change the swap behaviour of the profile or page saves;
- swap on `null`, create a card, write the page record, or use `applyWrites` or a commit swap;
- retry a card write;
- replace a listed image, or store picture bytes anywhere except the member's PDS blob;
- write `width`, `surface` or `createdAt`;
- touch visibility or OpenFGA tuples;
- raise the API's 32 KiB body cap;
- add a dependency;
- import Crepe outside `markdown-editor/`.
