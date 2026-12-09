<!--
  "Edit as Markdown": a card's words as the Markdown the card already stores (the editor reads and writes Markdown,
  markdown-editor.svelte), in a plain text box, with a Markdown file to import in their place. Nothing replaces the
  card's words until Apply, so an imported file is always seen first. Bits UI owns the dialog's focus trap, Escape and
  ARIA (bits-ui 2.20.6 Dialog); the browser's file input picks the file. The page decides where focus goes after.
-->
<script lang="ts">
  import IconButton from "#lib/components/icon-button.svelte";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Dialog from "@unset-sh/ui/components/ui/dialog/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Textarea } from "@unset-sh/ui/components/ui/textarea/index.js";
  import { graphemeCount } from "#lib/profile-limits.ts";
  import { readMarkdownFile } from "./markdown-file.ts";

  let {
    open = $bindable(false),
    refusal,
    maxCharacters,
    onapply,
    onclose,
  }: {
    open?: boolean;
    /** Why the card cannot hold these words, or null when it can; Apply waits until it can, and says why once the words change. */
    refusal: (text: string) => string | null;
    /** The most characters (graphemes) a card holds, which the running count is out of. */
    maxCharacters: number;
    /** Replaces the card's words with `text`. */
    onapply: (text: string) => void;
    /** The dialog has closed; `applied` says whether by Apply. The caller moves focus. */
    onclose: (applied: boolean) => void;
  } = $props();

  let text = $state("");
  /** What the last picked file came to: loaded, or why not. */
  let picked = $state<{ loaded: string } | { refusal: string } | null>(null);
  let applied = false;
  let input = $state<HTMLInputElement>();
  let box = $state<HTMLTextAreaElement | null>(null);

  /** The words the dialog opened on, which say nothing is wrong until they are changed or a file replaces them. */
  let opened = "";
  const refused = $derived(open ? refusal(text) : null);
  const changed = $derived(text !== opened || picked !== null);
  const shownRefusal = $derived(changed ? refused : null);
  const count = $derived(open ? graphemeCount(text) : 0);
  const fileRefusal = $derived(picked !== null && "refusal" in picked ? picked.refusal : null);
  const id = $props.id();
  /** The help line and the count always describe the words; an error does while it shows. */
  const describedBy = $derived(
    [`${id}-help`, `${id}-count`, fileRefusal === null ? "" : `${id}-file`, shownRefusal === null ? "" : `${id}-limit`]
      .filter((each) => each !== "")
      .join(" "),
  );

  /** Opens the dialog on `words`; `file` first asks the browser for a file and opens on the one picked. */
  export function show(words: string, from: "words" | "file") {
    text = words;
    opened = words;
    picked = null;
    applied = false;
    if (from === "words") open = true;
    else input?.click();
  }

  async function pick(event: Event & { currentTarget: HTMLInputElement }) {
    const file = event.currentTarget.files?.[0];
    // Cleared, so picking the same file again is a change too.
    event.currentTarget.value = "";
    if (file === undefined) return;
    const read = await readMarkdownFile(file);
    if ("text" in read) {
      text = read.text;
      picked = { loaded: `${file.name} loaded. Check it, then apply.` };
    } else picked = read;
    // Opening hands the words focus (openFocus); picked from the open dialog, focus stays on its Import button.
    open = true;
  }

  function apply() {
    if (refused !== null) return;
    applied = true;
    onapply(text);
    open = false;
  }

  function openFocus(event: Event) {
    event.preventDefault();
    box?.focus();
    box?.setSelectionRange(0, 0);
  }

  function closeFocus(event: Event) {
    event.preventDefault();
    onclose(applied);
  }
</script>

<input bind:this={input} type="file" accept=".md,.markdown,text/markdown,text/plain" hidden onchange={pick} />

<Dialog.Root bind:open>
  <!-- The dialog is narrow by default (sm:max-w-md); source text wants the width of a page. -->
  <Dialog.Content
    class="sm:max-w-3xl"
    showCloseButton={false}
    onOpenAutoFocus={openFocus}
    onCloseAutoFocus={closeFocus}
  >
    <Dialog.Header class="flex-row flex-wrap items-center gap-2">
      <Dialog.Title id="{id}-title">Edit as Markdown</Dialog.Title>
      <IconButton
        type="button"
        variant="outline"
        class="ms-auto"
        icon="upload"
        label="Import a .md file"
        onclick={() => input?.click()}
      />
    </Dialog.Header>
    <Field.Field data-invalid={shownRefusal !== null || fileRefusal !== null ? true : undefined}>
      <Field.Description id="{id}-help">
        The same text as the card, written as Markdown. Headings, lists, quotes, code, tables, links, bold, italic and
        strikethrough come through.
      </Field.Description>
      <!-- Brand's source recipe (data-source) draws it monospace on the sunken surface; it grows with its words up to
           most of the window, then scrolls. -->
      <Textarea
        bind:ref={box}
        bind:value={text}
        data-source
        class="max-h-[60dvh]"
        spellcheck="true"
        aria-labelledby="{id}-title"
        aria-describedby={describedBy}
        aria-invalid={shownRefusal !== null ? true : undefined}
      />
      {#if fileRefusal !== null}<Field.Error id="{id}-file">{fileRefusal}</Field.Error>{/if}
      {#if shownRefusal !== null}<Field.Error id="{id}-limit">{shownRefusal}</Field.Error>{/if}
      <Field.Description role="status">{picked !== null && "loaded" in picked ? picked.loaded : ""}</Field.Description>
    </Field.Field>
    <Dialog.Footer class="flex-row flex-wrap items-center">
      <Field.Description id="{id}-count" class="basis-full sm:basis-auto">
        <span data-count>{count.toLocaleString("en")}</span> of {maxCharacters.toLocaleString("en")} characters
      </Field.Description>
      <Dialog.Close>
        {#snippet child({ props })}
          <Button {...props} type="button" variant="outline" class="ms-auto">Cancel</Button>
        {/snippet}
      </Dialog.Close>
      <Button type="button" disabled={refused !== null} onclick={apply}>Apply to card</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
