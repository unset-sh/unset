<script lang="ts">
  import "@milkdown/crepe/theme/common/style.css";
  import type { Crepe } from "@milkdown/crepe";
  import type { replaceAll as ReplaceAll } from "@milkdown/kit/utils";
  import { shift, size } from "@floating-ui/dom";
  import { cn, type WithElementRef } from "@unset-sh/ui/utils.js";
  import type { HTMLAttributes } from "svelte/elements";
  import { onMount, untrack } from "svelte";
  import DOMPurify from "dompurify";
  import type {} from "trusted-types";
  import { ValueSync } from "./value-sync.ts";
  import { createWordsActions, type WordsActions } from "./words-actions.ts";

  type MarkdownEditorProps = WithElementRef<HTMLAttributes<HTMLDivElement>> & {
    value?: string;
    images?: readonly unknown[];
    placeholder?: string;
    readonly?: boolean;
    /** The editable text's accessible name, or the id of the element that names it. */
    label?: string;
    labelledby?: string;
    /** What the card's right-click menu runs on the words; null until the editor exists. */
    actions?: WordsActions | null | undefined;
  };

  let {
    ref = $bindable(null),
    value = $bindable(""),
    // Accepted so callers can pass the same props as MarkdownBody; the editor never reads it.
    images: _images,
    placeholder = "Write…",
    readonly = false,
    label,
    labelledby,
    actions = $bindable(null),
    class: className,
    "data-slot": dataSlot = "markdown-editor",
    ...restProps
  }: MarkdownEditorProps = $props();

  // The selection bar, the block handle and the slash menu draw their icons by assigning HTML (Vue's innerHTML,
  // since Vue's own "vue" policy is not allowed below), which the page's Trusted Types rule refuses as a plain
  // string. The default policy applies to every such assignment on the page, so it passes only an SVG drawing,
  // through DOMPurify's SVG profile, which drops scripts, event handlers and foreign HTML, and text with no "<" in it
  // (an ordered list's number, "1.", is assigned the same way; with no "<" the string cannot make an element)
  // (https://github.com/cure53/DOMPurify/blob/3.5.0/README.md, "USE_PROFILES"). Anything else is refused: the policy
  // throws, so the assignment throws instead of passing markup through
  // (https://w3c.github.io/trusted-types/dist/spec/#default-policy-hdr; the spec's other refusal, returning null, is
  // outside @types/trusted-types 2.0.7's `createHTML(): string`). DOMPurify parses through its own
  // "dompurify" policy (dompurify 3.5.0 dist/purify.es.mjs, _createTrustedTypesPolicy), allowed in vite.config.ts.
  const svgIcon = /^\s*<svg[\s>][\s\S]*<\/svg>\s*$/i;

  function allowEditorIcons(): void {
    const trusted = window.trustedTypes;
    if (trusted === undefined || trusted.defaultPolicy !== null) return;
    trusted.createPolicy("default", {
      createHTML(input: string): string {
        if (!input.includes("<")) return input;
        if (!svgIcon.test(input)) throw new TypeError("Trusted Types: only an SVG icon may be assigned as HTML.");
        return DOMPurify.sanitize(input, { USE_PROFILES: { svg: true }, RETURN_TRUSTED_TYPE: false });
      },
    });
  }

  // The editor once it has been created, and Milkdown's replaceAll (@milkdown/kit 7.23.0 utils), which writes a
  // value the editor did not report into it.
  let live = $state.raw<{ crepe: Crepe; replaceAll: typeof ReplaceAll } | null>(null);
  const sync = new ValueSync(untrack(() => value));

  $effect(() => {
    const editor = live;
    const next = value;
    if (editor === null || !sync.needsWrite(next)) return;
    editor.crepe.editor.action(editor.replaceAll(next));
    sync.wrote(next, editor.crepe.getMarkdown());
  });

  // CodeMirror's keymap makes Tab indent inside a code block, and its own way out (Escape, then Tab; view 6.44.0
  // `tabFocusMode`) is not announced to anyone, so a keyboard user is stuck there (WCAG 2.1.2). The listener runs
  // before CodeMirror's, on the way down to the code block, and only stops the event: the browser's own Tab then
  // moves focus.
  // Crepe draws a list as `ol > div > li`, which axe reports as not a list (`list`, `listitem`), and its config does not
  // reach it: the wrapper takes the item's role and the `li` gives it up, which axe accepts.
  function repairAccessibility(root: HTMLElement): MutationObserver {
    const repair = () => {
      for (const item of root.querySelectorAll(".milkdown-list-item-block:not([role])")) {
        item.setAttribute("role", "listitem");
        item.querySelector(":scope > li")?.setAttribute("role", "presentation");
      }
    };
    repair();
    const observer = new MutationObserver(repair);
    observer.observe(root, { childList: true, subtree: true });
    return observer;
  }

  /**
   * Takes the words now. Milkdown reports them 200ms after the last change (plugin-listener 7.23.0 lib/index.js,
   * `debounce`), so a save key, Escape or a click away right after typing would otherwise miss the last words.
   */
  function report(): void {
    if (live === null) return;
    const next = sync.read(live.crepe.getMarkdown());
    if (next !== null) value = next;
  }

  function leaveCodeBlockOnTab(event: KeyboardEvent): void {
    if (event.key !== "Tab" || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.target instanceof Element && event.target.closest(".cm-editor") !== null) event.stopPropagation();
  }

  onMount(() => {
    let destroyed = false;
    let created = false;
    let instance: Crepe | undefined;
    let naming: MutationObserver | undefined;
    allowEditorIcons();

    void (async () => {
      const root = ref;
      if (!root) return;

      const [
        { Crepe },
        { editorViewCtx, editorViewOptionsCtx },
        { replaceAll, callCommand, $prose: milkdownPlugin },
        { indentPlugin },
        commonmark,
        { selectAll },
        { EditorView },
        { addLine, blockPlugins },
      ] = await Promise.all([
        import("@milkdown/crepe"),
        import("@milkdown/kit/core"),
        import("@milkdown/kit/utils"),
        import("@milkdown/kit/plugin/indent"),
        import("@milkdown/kit/preset/commonmark"),
        import("@milkdown/kit/prose/commands"),
        import("@codemirror/view"),
        import("./blocks.ts"),
      ]);
      if (destroyed) return;

      const crepe = new Crepe({
        root,
        defaultValue: value,
        // Latex, ImageBlock, AI and TopBar stay off. Crepe's upload plugin can insert a
        // blob: URL on drop or paste, and the document parser refuses that destination.
        features: {
          [Crepe.Feature.Latex]: false,
          [Crepe.Feature.ImageBlock]: false,
          [Crepe.Feature.AI]: false,
          [Crepe.Feature.TopBar]: false,
        },
        featureConfigs: {
          // No virtual cursor. prosemirror-virtual-cursor 0.4.2 draws its div from the selection alone and has no
          // option to hide it on blur (dist/index.js: the decoration needs only a text selection), so it stayed
          // on screen after focus left. Crepe's `virtual: false` (crepe 7.23.0 lib/esm/feature/cursor/index.js)
          // leaves the browser's own caret, which is only shown while the editor has focus.
          [Crepe.Feature.Cursor]: { virtual: false },
          // A code block's editable area has no accessible name otherwise (axe `aria-input-field-name`).
          [Crepe.Feature.CodeMirror]: { extensions: [EditorView.contentAttributes.of({ "aria-label": "Code" })] },
          [Crepe.Feature.Placeholder]: {
            text: placeholder,
            mode: "block",
          },
          // Crepe's slash menu (its block handle is hidden below). The menu opens above the caret when there
          // is room; plugin-slash 7.23.0 runs flip() and offset() first and these after
          // (src/slash-provider.ts, `middleware`), so it then slides back into the viewport and is no taller
          // than the space left, 8px from each edge (@floating-ui/dom 1.8.0 shift, size).
          [Crepe.Feature.BlockEdit]: {
            slashMenu: {
              floatingUIOptions: { placement: "top-start" },
              middleware: [
                shift({ padding: 8 }),
                size({
                  padding: 8,
                  apply({ availableHeight, elements }) {
                    elements.floating.style.maxHeight = `${Math.max(0, availableHeight)}px`;
                  },
                }),
              ],
            },
          },
        },
      });

      // The editable element is a multi-line text box named by the card (ProseMirror's `attributes` prop).
      crepe.editor.config((ctx) => {
        ctx.update(editorViewOptionsCtx, (options) => ({
          ...options,
          attributes: {
            role: "textbox",
            "aria-multiline": "true",
            // blocks.ts moves the block under the caret with these.
            "aria-keyshortcuts": "Alt+ArrowUp Alt+ArrowDown",
            ...(labelledby === undefined ? {} : { "aria-labelledby": labelledby }),
            ...(label === undefined ? {} : { "aria-label": label }),
          },
        }));
      });

      crepe.on((listener) => {
        listener.blur(report);
        listener.markdownUpdated((_ctx, markdown) => {
          // Loading the words makes the editor serialise them its own way, which is no edit: ignored until create()
          // returns, and what it then holds is recorded as the echo of the opened text.
          if (!created) return;
          const next = sync.fromEditor(markdown);
          if (next !== null) value = next;
        });
      });

      // Tab leaves the words, as it leaves any text box (WCAG 2.1.2). Crepe 7.23.0 always adds plugin-indent, whose
      // Tab inserts spaces wherever the caret is (lib/esm/index.js, `.use(indent)`; plugin-indent 7.23.0 lib/index.js,
      // `indentPlugin`), so it is taken out before the editor is made. Tab still nests a list item (preset-commonmark,
      // `SinkListItem`), and Shift-Tab lifts one. A code block's CodeMirror binds Tab to indent (crepe 7.23.0
      // lib/esm/feature/code-mirror/index.js, `indentWithTab`); `leaveCodeBlockOnTab` below gives it back.
      await crepe.editor.remove(indentPlugin);
      if (destroyed) return;

      // A press on a block's box selects it and can drag it; Alt+Up and Alt+Down move it (blocks.ts). Milkdown's
      // $prose wraps a ProseMirror plugin (@milkdown/kit 7.23.0 utils); Crepe adds its own the same way.
      crepe.editor.use(blockPlugins().map((plugin) => milkdownPlugin(() => plugin)));

      if (readonly) crepe.setReadonly(true);

      await crepe.create();
      created = true;
      sync.wrote(value, crepe.getMarkdown());

      if (destroyed) {
        await crepe.destroy();
        return;
      }
      instance = crepe;
      naming = repairAccessibility(root);
      live = { crepe, replaceAll };
      actions = createWordsActions(crepe, { editorViewCtx, callCommand, commonmark, selectAll, addLine });
    })();

    return () => {
      destroyed = true;
      naming?.disconnect();
      live = null;
      actions = null;
      const current = instance;
      instance = undefined;
      void current?.destroy();
    };
  });
</script>

<div
  bind:this={ref}
  data-slot={dataSlot}
  class={cn("markdown-editor-host text-foreground w-full min-w-0 text-base", className)}
  onkeydowncapture={(event) => {
    if (event.key === "Escape" || event.ctrlKey || event.metaKey) report();
    leaveCodeBlockOnTab(event);
  }}
  {...restProps}
></div>

<style>
  /* Crepe's sheet pads the words by 120px a side and paints a white page. The old editor
     filled the card and used the page's own type, so the words run the width of the card.
     The selection bar and the slash menu read Crepe's color variables. Those
     stay on the page's own tokens. */
  /* Crepe hangs its slash menu under the caret, absolutely placed in the editor. A brand card clips its overflow,
     which would cut it off; this stays until brand offers a card that does not clip. */
  :global([data-slot="card"]:has(.markdown-editor-host)) {
    overflow: visible;
  }

  /* No "+" and drag dots beside the blocks: a card's actions are in its right-click and More menus, and a block's type
     comes from the slash menu and markdown shortcuts. Crepe 7.23.0 ties the handle to the slash menu in one feature
     (BlockEdit) and has no setting for the handle alone: `blockHandle.shouldShow` is in its types, but plugin-block
     7.23.0 never reads it (lib/index.js has no `shouldShow`). The feature stays on for the slash menu, so the handle
     is hidden here. */
  .markdown-editor-host :global(.milkdown .milkdown-block-handle) {
    display: none !important;
  }

  .markdown-editor-host :global(.milkdown) {
    width: 100%;
    background: transparent;
    color: inherit;
    font-family: inherit;
    font-size: inherit;
    --crepe-color-background: transparent;
    --crepe-color-on-background: var(--foreground);
    --crepe-color-surface: var(--popover);
    --crepe-color-surface-low: var(--muted);
    --crepe-color-on-surface: var(--popover-foreground);
    --crepe-color-on-surface-variant: var(--muted-foreground);
    --crepe-color-outline: var(--muted-foreground);
    --crepe-color-primary: var(--foreground);
    --crepe-color-secondary: var(--secondary);
    --crepe-color-on-secondary: var(--secondary-foreground);
    --crepe-color-inverse: var(--foreground);
    --crepe-color-on-inverse: var(--background);
    --crepe-color-inline-code: var(--foreground);
    --crepe-color-error: var(--destructive);
    --crepe-color-hover: var(--accent);
    --crepe-color-selected: var(--accent);
    --crepe-color-inline-area: var(--muted);
    --crepe-font-default: var(--font-sans);
    --crepe-font-title: var(--font-heading);
    --crepe-font-code: var(--font-mono);
    --crepe-shadow-1: 0 1px 2px rgb(0 0 0 / 0.24);
  }

  .markdown-editor-host :global(.milkdown .ProseMirror) {
    width: 100%;
    max-width: none;
    padding: 0;
  }

  .markdown-editor-host :global(.milkdown .milkdown-slash-menu) {
    overflow: auto;
    overscroll-behavior: contain;
  }

  /* The code block's language picker and Copy button: a target of at least 24px (WCAG 2.5.8; Crepe draws 20px) that
     shows where the keyboard is (WCAG 2.4.7; Crepe removes the outline). */
  .markdown-editor-host :global(.milkdown .milkdown-code-block .tools .language-button),
  .markdown-editor-host :global(.milkdown .milkdown-code-block .tools-button-group > button) {
    min-height: 1.5rem;
    min-width: 1.5rem;
  }

  .markdown-editor-host :global(.milkdown .milkdown-code-block .tools .language-button:focus-visible),
  .markdown-editor-host :global(.milkdown .milkdown-code-block .tools-button-group > button:focus-visible) {
    outline: 2px solid var(--ring);
    outline-offset: 2px;
  }

  .markdown-editor-host :global(.milkdown .ProseMirror > *) {
    width: 100%;
    max-width: none;
  }
</style>
