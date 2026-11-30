---
id: milkdown-api
type: reference
status: active
summary: Index of the pinned Milkdown docs for the Crepe editor. A page title is not a stored record.
specialists: svelte-file-editor, unset-architect
entity: [editor, crepe]
provenance: external
---

# Milkdown API index

Reference list for agents. Official docs, grouped the way Milkdown’s architecture is layered: editor, plugins, syntax presets, and the UI components those plugins render. Versions in this repo are pinned separately. Do not treat a page title as a stored record.

Architecture: <https://milkdown.dev/docs/guide/architecture-overview>

Guides for building an editor, not for records:

| Guide | Docs |
| --- | --- |
| Using the kit | <https://milkdown.dev/docs/guide/using-milkdown-kit> |
| Code highlighting | <https://milkdown.dev/docs/guide/code-highlighting> |
| Composable plugins | <https://milkdown.dev/docs/plugin/composable-plugins> |
| Using components | <https://milkdown.dev/docs/plugin/using-components> |
| Example: iframe | <https://milkdown.dev/docs/plugin/example-iframe-plugin> |
| Example: marker | <https://milkdown.dev/docs/plugin/example-marker-plugin> |
| Example: tooltip | <https://milkdown.dev/docs/plugin/example-tooltip-plugin> |
| Example: slash | <https://milkdown.dev/docs/plugin/example-slash-plugin> |
| Example: block | <https://milkdown.dev/docs/plugin/example-block-plugin> |

## Editor

| Piece | Docs | Role |
| --- | --- | --- |
| Crepe | <https://milkdown.dev/docs/api/crepe> | Ready editor. Features on or off. `getMarkdown()` / `markdownUpdated`. |
| Core | <https://milkdown.dev/docs/api/core> | Plugin loader and editor. |
| Ctx | <https://milkdown.dev/docs/api/ctx> | Slices and timers shared by plugins. Not document content. |
| Utils | <https://milkdown.dev/docs/api/utils> | Plugin helpers. |
| Transformer | <https://milkdown.dev/docs/api/transformer> | Markdown ↔ ProseMirror. Remark in, remark out. |

## Syntax presets

| Piece | Docs | Role |
| --- | --- | --- |
| CommonMark | <https://milkdown.dev/docs/api/preset-commonmark> | The markdown Crepe writes: paragraphs, headings, emphasis, links, images, lists, code, quotes. |
| GFM | <https://milkdown.dev/docs/api/preset-gfm> | Tables, strikethrough, task lists, autolinks, added on top of CommonMark. |

## UI components

These are how a node looks and how the member edits it. The saved form is still the markdown from the transformer, except where a component points at a blob the markdown cannot carry.

| Piece | Docs |
| --- | --- |
| Code block | <https://milkdown.dev/docs/api/component-code-block> |
| Image block | <https://milkdown.dev/docs/api/component-image-block> |
| Inline image | <https://milkdown.dev/docs/api/component-image-inline> |
| Link tooltip | <https://milkdown.dev/docs/api/component-link-tooltip> |
| List item | <https://milkdown.dev/docs/api/component-list-item-block> |
| Table | <https://milkdown.dev/docs/api/component-table-block> |

## Plugins

Editor behaviour. Not records.

| Piece | Docs | Role |
| --- | --- | --- |
| Listener | <https://milkdown.dev/docs/api/plugin-listener> | `markdownUpdated` and the other editor events. |
| Emoji | <https://milkdown.dev/docs/api/plugin-emoji> | Typing shortcut. The character is what gets stored. |
| Highlight | <https://milkdown.dev/docs/api/plugin-highlight> | Mark syntax, if the preset serializes it. |
| Tooltip | <https://milkdown.dev/docs/api/plugin-tooltip> | Selection UI. |
| Slash | <https://milkdown.dev/docs/api/plugin-slash> | Slash menu. |
| Block | <https://milkdown.dev/docs/api/plugin-block> | Block handle. |
| Indent | <https://milkdown.dev/docs/api/plugin-indent> | Indent commands. |
| Trailing | <https://milkdown.dev/docs/api/plugin-trailing> | Empty paragraph at the end. |
| Upload | <https://milkdown.dev/docs/api/plugin-upload> | Puts a file into the editor. The bytes belong in a blob, not in this plugin. |
| Clipboard | <https://milkdown.dev/docs/api/plugin-clipboard> | Copy and paste. Needs the `ProseMirrorClipboard` trusted-types name. |
| Collab | <https://milkdown.dev/docs/api/plugin-collab> | Live co-editing session. Not the saved post. |
| Streaming | <https://milkdown.dev/docs/api/plugin-streaming> | Incremental insert while text is still arriving. |
| Diff | <https://milkdown.dev/docs/api/plugin-diff> | Shows a difference. Not the post itself. |
