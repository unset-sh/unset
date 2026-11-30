---
id: public-profile-page
type: plan
status: active
summary: The public profile is one script-free card from the existing public read. It does not render cards or call the PDS from the web app.
specialists: unset-architect, svelte-file-editor
entity: [profile]
provenance: self
---

# Public profile page implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show the public profile as one script-free card: letter, name, handle, description, and DID, from the public read that already exists.

**Architecture:** `GET /users/:actor/profile` stays the source. The web route stays server-rendered (`csr = false`) and outside the signed-in shell. The page uses the shadcn `Card` and `Separator` already in `apps/web`. It does not read `sh.unset.actor.page` or `sh.unset.actor.card`, and it does not mount the editor. Reviewed by the Svelte pass `2fb57110-e556-4155-ac15-0f231727c01b`, the architecture pass `1e300486-1787-4aa5-959f-50dae622029f`, and the AT Protocol pass `963f7f65-e03a-41a6-bb8d-2db7103b73d7`.

**Tech Stack:** SvelteKit 3, Svelte 5.57.3, the existing public profile API, shadcn-svelte `Card` and `Separator`.

**Spec:** `sh.unset.actor.profile` (`displayName`, `description`). Identity (`did`, `handle`, including `handle.invalid`) comes from the installed resolver. The old public page at `/Users/alex/Documents/unset/interfaces/web/src/routes/@[actor]/` is the reference for what a visitor saw, not the data path.

## Global Constraints

- Do not add an index, a PDS call from the web app, or a change to the API or the lexicon.
- Do not show headline, location, website, avatar shape, or `createdAt`. Description is the bio. Cards stay in the product. This slice does not render them. They are the next slice, after the card lexicon names a reusable card instead of a profile-only one.
- Do not send avatar bytes. The letter is the placeholder. Identicons are later.
- Show the handle string the resolver returned, including `handle.invalid`.
- Do not set `csr = true`. Do not add `<svelte:head>`. The root `Seo` already sets the title and preview tags from the load.
- Do not import the markdown editor, `TextCard`, or the settings profile form.
- Description stays plain text. Line breaks are kept. It does not become links or HTML.
- `searchVisible` stays `false`.

## Review Focus

- `handle.invalid` is visible on the handle line, and the address stays the DID. Tested in Task 1.
- The document title and the `h1` are the same `name` string from the load. Tested in Task 1.
- The letter placeholder has an accessible name equal to that `name`, and the grapheme is hidden from the name. Task 2.
- A public route must not gain a script. This slice does not set `csr` and does not import the editor.

---

### Task 1: One name for the title and the heading

**Files:**
- Modify: `apps/web/src/routes/(public)/@[actor]/path.ts`
- Modify: `apps/web/src/routes/(public)/@[actor]/path.test.ts`
- Modify: `apps/web/src/routes/(public)/@[actor]/+page.server.ts`

**Interfaces:**
- Consumes: `{ did: string; handle?: string; displayName?: string }`
- Produces: `export function profileName(profile: { readonly did: string; readonly handle?: string; readonly displayName?: string }): string`

`displayName` when set, otherwise the handle, otherwise the DID when the handle is missing or `handle.invalid`. The load already computes this inline for `seo.title`. Use `profileName` there and return it as `name`.

- [ ] **Step 1: Write the failing tests in `path.test.ts`**

- `profileName({ did: "did:plc:abc", handle: "ada.example.com", displayName: "Ada" })` is `"Ada"`.
- `profileName({ did: "did:plc:abc", handle: "ada.example.com" })` is `"ada.example.com"`.
- `profileName({ did: "did:plc:abc", handle: "handle.invalid" })` is `"did:plc:abc"`.
- `profileName({ did: "did:plc:abc" })` is `"did:plc:abc"`.

- [ ] **Step 2: Run the test and confirm it fails**

Run from `apps/web`: `bunx --bun vitest run src/routes/\(public\)/@[actor]/path.test.ts`
Expected: fail because `profileName` is not exported.

- [ ] **Step 3: Implement `profileName` and return `name` from the load**

Replace the inline `name` in `+page.server.ts` with `profileName(read.profile)`. Add `name` to the returned object. Keep `seo.title` as that same string.

- [ ] **Step 4: Run the test and confirm it passes**

Run: `bunx --bun vitest run src/routes/\(public\)/@[actor]/path.test.ts` from `apps/web`.
Expected: pass.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/routes/\(public\)/@[actor]/path.ts apps/web/src/routes/\(public\)/@[actor]/path.test.ts apps/web/src/routes/\(public\)/@[actor]/+page.server.ts
git commit -m "$(cat <<'EOF'
Use one name for the public profile title and heading.

EOF
)"
```

### Task 2: The public card

**Files:**
- Modify: `apps/web/src/routes/(public)/@[actor]/+page.svelte`

**Interfaces:**
- Consumes: `data.name` from Task 1, and `data.profile` (`handle`, `description`, `did`)
- Produces: one `main`, one `h1`, the existing skip link

- [ ] **Step 1: Rewrite the page**

Keep the skip link as the first focusable control, `href="#main"`, text “Skip to content”. `main` keeps `id="main"` and `tabindex="-1"`.

Inside `main`, one `Card.Root` from `#lib/components/ui/card/index.js`, `role="region"`, `aria-labelledby` pointing at the `h1`. `Card.Header` holds `Card.Title` as a `div` with the `h1` inside it. The `h1` text is `data.name`. The letter sits above the title: a `span` with `role="img"`, `aria-label={data.name}`, equal width and height (`size-16`). The first grapheme, from `Intl.Segmenter` as the page does now, is inside that span with `aria-hidden="true"`. Derive the grapheme with `$derived.by` from `data.name`. Do not use `$effect` or `onMount`.

`Card.Description` is the handle when `data.profile.handle` is a non-empty string, including `handle.invalid`. No `@` prefix.

`Card.Content` shows `data.profile.description` as a `p` with `whitespace-pre-line` when the description is present. Under it, a `Separator` from `#lib/components/ui/separator/index.js`, then a `dl`: `dt` “DID”, `dd` with the DID in `code`. When the description is absent, omit the paragraph and the separator, and still show the DID.

No second heading. No `<svelte:head>`. No editor import.

- [ ] **Step 2: Check the page**

Run from `apps/web`: `bun run check`
Expected: exit 0. If `check` is too broad for this machine, run the package typecheck the web `AGENTS.md` names and say which command ran.

- [ ] **Step 3: Commit**

```bash
git add apps/web/src/routes/\(public\)/@[actor]/+page.svelte
git commit -m "$(cat <<'EOF'
Show the public profile as a card.

EOF
)"
```

## Out of this plan

The card column. Cards stay, and a profile page, another account page, and a later community page should list the same card records. That needs the lexicon rework in `.agents/notes/plans/2026-11-28-embed-image-library.md`: `sh.unset.actor.card` becomes a card that is not tied to the profile, text uses `sh.unset.md.defs#document`, and pictures use `sh.unset.embed.defs#imageRef` instead of a blob on the card. `sh.unset.actor.page` remains the profile’s ordered list. A community page is a later record with the same list shape. Do not render `sh.unset.block.*` on this page.

Avatar bytes, identicons, place, website, and search listing. Settings privacy on `sh.unset.actor.page` does not affect this URL until a later slice reads that record. The owner’s settings form stays a different screen.
