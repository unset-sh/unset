---
id: crepe-editor-boundary
type: plan
status: active
summary: Crepe stays in apps/web behind a markdown body. The text card imports that body and does not import Milkdown.
specialists: unset-architect, svelte-file-editor
entity: [editor, crepe]
provenance: self
---

# Crepe editor boundary implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep Crepe inside the web app, behind a markdown body the text card can import, with the app's own card around it.

**Architecture:** Crepe stays in `apps/web`. One web app is the only renderer, so a workspace package would have a single consumer. `packages/lexicons` remains the shared document. `markdown-body/` is the contract the card imports: `value`, `images`, `placeholder`, and `readonly`. `markdown-editor/` is the Crepe adapter and the only folder that imports `@milkdown/*`. The text card is the app's own UI: the existing shadcn `Card` around that body. Crepe still draws its own toolbar, slash menu, and block handle. Dressing those uses Crepe 7.23.0's own `features`, `featureConfigs` (`buildToolbar`, `buildMenu`), icon SVG strings, and `.milkdown` CSS variables, and that config stays inside `markdown-editor/`. It does not accept a Svelte component. This plan does not replace those widgets with shadcn components, and it does not apply that config yet. It does not mount the editor on a route. Theme imports stay `theme/common/style.css` and `theme/frame.css`. The web app already imports `@unset-sh/brand/tokens.css`. Crepe does not import the brand package. When the editor is dressed, `markdown-editor/` sets Crepe's `--crepe-*` variables from the brand tokens already on the page (`--background`, `--foreground`, `--card`, `--border`, `--primary`, and the font tokens). Brand does not learn Crepe's names.

**Tech Stack:** `@milkdown/crepe` 7.23.0 in `apps/web`, Svelte 5, Vitest via `bun run test` in `apps/web`.

**Spec:** Installed Crepe 7.23.0 types. Live docs at https://milkdown.dev/docs/api/crepe are one patch ahead (7.23.1) and are not the pin. GFM tables, task lists, and strikethrough follow https://github.github.com/gfm/ sections 4.10, 5.3, and 6.5. The string and image-ref contract is `.agents/notes/plans/2026-11-28-embed-image-library.md`.

## Global Constraints

- Do not add `packages/markdown`. Do not move `@milkdown/crepe` out of `apps/web`.
- Do not upgrade `@milkdown/crepe`. 7.23.1 is inside the seven-day age window.
- Leave `Latex`, `ImageBlock`, `AI`, and `TopBar` false. Leave Toolbar, Table, CodeMirror, ListItem, LinkTooltip, Cursor, BlockEdit, and Placeholder as the draft has them.
- Do not add `onUpload`, a directive plugin, `remark-math`, or a store for table borders, column widths, or paragraph alignment.
- Do not replace Crepe's toolbar, slash menu, or block handle with shadcn components. `features`, `featureConfigs`, icon strings, and `.milkdown` variables stay inside `markdown-editor/`. `MarkdownBodyProps` does not include them.
- The text card imports `markdown-body` only. It does not import `markdown-editor` or `@milkdown`.
- Do not add `happy-dom`, `jsdom`, or Playwright. This plan does not call `create()`.
- `images` is `readonly unknown[] | undefined`. The Crepe adapter accepts it and does not read it.
- Public routes keep `csr = false`. This plan does not add a gate-test case that needs a built server.

## Review Focus

- A dropped or pasted image can still become a `blob:` URL inside Crepe. This plan does not execute Crepe. The library plan's `parseDocument` refuses a `blob:` destination. The Crepe file comments that, and Task 2 asserts the comment.
- Importing the editor on a public route would ship its CSS. Task 2 fails if any file under `apps/web/src/routes` imports `markdown-editor`, `markdown-body`, or `@milkdown`.
- `value` is applied as Crepe's `defaultValue` at mount. Crepe 7.23.0 has no markdown setter. No code writes `value` again after `create()`.

---

### Task 1: Copied-component check

**Files:**
- Modify: `apps/web/src/lib/components/ui/source.test.ts`
- Test: that file

**Interfaces:**
- Consumes: the existing `source.json` hash check
- Produces: `markdown-editor/`, `markdown-body/`, and `text-card/` are outside that check. Every other file under `ui/` stays recorded.

- [ ] **Step 1: Confirm the current test fails on the draft**

Run from `apps/web`: `bunx --bun vitest run src/lib/components/ui/source.test.ts`
Expected: fail naming `markdown-editor` or `text-card`.

- [ ] **Step 2: Skip those folders in `no_file_in_the_folder_is_unrecorded`**

Filter out paths that include `/markdown-editor/`, `/markdown-body/`, or `/text-card/`. Leave the hash check as it is.

- [ ] **Step 3: Run the test and confirm it passes**

Run: `bunx --bun vitest run src/lib/components/ui/source.test.ts` from `apps/web`.
Expected: pass. `markdown-body` is absent until Task 2; re-run this test at the end of Task 2.

- [ ] **Step 4: Commit**

```bash
git add apps/web/src/lib/components/ui/source.test.ts
git commit -m "$(cat <<'EOF'
Keep the markdown editor out of the copied component hashes.

EOF
)"
```

### Task 2: Markdown body in front of the Crepe adapter

**Files:**
- Create: `apps/web/src/lib/components/ui/markdown-body/body.ts`
- Create: `apps/web/src/lib/components/ui/markdown-body/index.ts`
- Modify: `apps/web/src/lib/components/ui/markdown-editor/markdown-editor.svelte`
- Modify: `apps/web/src/lib/components/ui/text-card/text-card.svelte`
- Create: `apps/web/src/lib/components/ui/markdown-body/body.test.ts`

**Interfaces:**
- Consumes: the draft Crepe component and the shadcn `Card` already used by the text card
- Produces:
  - `export type MarkdownBodyProps = { value?: string; images?: readonly unknown[]; placeholder?: string; readonly?: boolean }` in `body.ts`. This file imports nothing from `@milkdown` or `markdown-editor`.
  - `markdown-body/index.ts` exports `MarkdownBody` by importing the Crepe component. That import is the composition point.
  - The text card keeps `Card.Root`, `Card.Header`, `Card.Title`, and `Card.Content`, and puts `MarkdownBody` in the content.

- [ ] **Step 1: Write the failing test**

Read the files as text. Assert:

- `body.ts` contains `MarkdownBodyProps` and `readonly unknown[]`, and does not contain `@milkdown`, `Crepe`, `defaultValue`, or `markdown-editor`.
- `markdown-body/index.ts` imports the Crepe component from `markdown-editor` and exports `MarkdownBody`. It does not contain `@milkdown`.
- `text-card.svelte` imports `markdown-body` and `#lib/components/ui/card`, contains `images`, and does not contain `@milkdown` or `markdown-editor`.
- `text-card/index.ts` does not contain `@milkdown` or `markdown-editor`.
- `markdown-editor.svelte` contains `listener.markdownUpdated`, `value = markdown`, and `Latex`, `ImageBlock`, `AI`, and `TopBar` set to `false`.
- `markdown-editor.svelte` contains a comment that a dropped image can become a `blob:` URL and that the document parser refuses that destination.
- `markdown-editor.svelte` does not contain `onUpload` or `createObjectURL`.
- No file under `apps/web/src/routes` contains `markdown-editor`, `markdown-body`, or `text-card`.

- [ ] **Step 2: Run the test and confirm it fails**

Run: `bunx --bun vitest run src/lib/components/ui/markdown-body/body.test.ts` from `apps/web`.
Expected: fail because `markdown-body` does not exist.

- [ ] **Step 3: Add the body and point the card at it**

Create `body.ts` with `MarkdownBodyProps` only. Create `index.ts` that imports the existing Crepe component and exports it as `MarkdownBody`. Add `images` to the Crepe props and to the card. Change the card's editor import to `MarkdownBody`. Keep the shadcn `Card` markup. Do not read `images` inside `onMount`. Do not change feature flags or CSS imports. Comment, next to the feature flags, that Crepe's upload plugin can insert a `blob:` URL on drop or paste, and that the document parser refuses that destination.

- [ ] **Step 4: Run the tests**

Run: `bunx --bun vitest run src/lib/components/ui/markdown-body/body.test.ts` from `apps/web`.
Expected: pass. Then re-run `src/lib/components/ui/source.test.ts`.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/lib/components/ui/markdown-body apps/web/src/lib/components/ui/markdown-editor apps/web/src/lib/components/ui/text-card apps/web/src/lib/components/ui/source.test.ts
git commit -m "$(cat <<'EOF'
Put the Crepe editor behind the markdown body.

EOF
)"
```

### Task 3: Crepe import stays in the editor folder

**Files:**
- Create: `apps/web/scripts/boundary-fixtures/src/lib/components/ui/text-card/crepe.ts`
- Modify: `apps/web/scripts/boundaries.test.ts`

**Interfaces:**
- Consumes: the existing rule `sdk-home:@milkdown/[^/]+` in `apps/web/.dependency-cruiser.cjs`
- Produces: a fixture outside `markdown-editor/` that imports `@milkdown/crepe` and is asserted to break that rule

- [ ] **Step 1: Add the fixture**

```ts
import { Crepe } from "@milkdown/crepe";

export const editor = Crepe;
```

The fixtures README says these files are cruised and not typechecked.

- [ ] **Step 2: Assert the rule in `boundaries.test.ts`**

Add `expect(found.get("src/lib/components/ui/text-card/crepe.ts")).toContain("sdk-home:@milkdown/[^/]+");` beside the other fixture expects.

- [ ] **Step 3: Run the boundary test**

Run: `bunx --bun vitest run scripts/boundaries.test.ts` from `apps/web`.
Expected: pass, including the new expect.

- [ ] **Step 4: Commit**

```bash
git add apps/web/scripts/boundary-fixtures/src/lib/components/ui/text-card/crepe.ts apps/web/scripts/boundaries.test.ts
git commit -m "$(cat <<'EOF'
Refuse a Crepe import outside the markdown editor.

EOF
)"
```

## Out of this plan

No crop UI, no shadcn replacement for Crepe's toolbar, no `buildToolbar` or `buildMenu` in this slice, no route, and no call to `editor.create()`. A later editor replaces `markdown-editor/` and the import in `markdown-body/index.ts`. The card keeps the shadcn shell and `MarkdownBody`. A native phone editor, when one exists, reads the same lexicon string. It does not import this Svelte component.
