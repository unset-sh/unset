<!--
  "Edit as Markdown": a card's words as the Markdown the card already stores (the editor reads and writes Markdown,
  markdown-editor.svelte), in a plain text box, with a Markdown file to import in their place. Nothing replaces the
  card's words until Apply, so an imported file is always seen first. Bits UI owns the dialog's focus trap, Escape and
  ARIA (bits-ui 2.20.6 Dialog); the browser's file input picks the file. The page decides where focus goes after.
-->
<script lang="ts">
  import { Icon } from "#lib/components/icon/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Dialog from "#lib/components/ui/dialog/index.js";
  import * as Field from "#lib/components/ui/field/index.js";
  import { Textarea } from "#lib/components/ui/textarea/index.js";
  import { readMarkdownFile } from "./markdown-file.ts";

  let {
    open = $bindable(false),
    refusal,
    onapply,
    onclose,
  }: {
    open?: boolean;
    /** Why the card cannot hold these words, or null when it can; Apply waits until it can. */
    refusal: (text: string) => string | null;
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

  const tooLong = $derived(open ? refusal(text) : null);
  const id = $props.id();

  /** Opens the dialog on `words`; `file` first asks the browser for a file and opens on the one picked. */
  export function show(words: string, from: "words" | "file") {
    text = words;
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
    open = true;
    box?.focus();
  }

  function apply() {
    if (tooLong !== null) return;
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
  <Dialog.Content
    class="sm:max-w-3xl"
    showCloseButton={false}
    onOpenAutoFocus={openFocus}
    onCloseAutoFocus={closeFocus}
  >
    <Dialog.Header class="flex-row flex-wrap items-center justify-between gap-2">
      <Dialog.Title id="{id}-title">Edit as Markdown</Dialog.Title>
      <Button type="button" variant="outline" size="sm" onclick={() => input?.click()}>
        <Icon name="upload" size={16} />
        Import .md file
      </Button>
    </Dialog.Header>
    <Dialog.Description id="{id}-help">
      The same text as the card, written as Markdown. Headings, lists, quotes, code, tables, links, bold, italic and
      strikethrough come through.
    </Dialog.Description>
    <Field.Field data-invalid={tooLong !== null || (picked !== null && "refusal" in picked) ? true : undefined}>
      <Textarea
        bind:ref={box}
        bind:value={text}
        class="max-h-[60dvh] min-h-64"
        spellcheck="true"
        aria-labelledby="{id}-title"
        aria-describedby="{id}-help{tooLong === null ? '' : ` ${id}-limit`}"
        aria-invalid={tooLong !== null ? true : undefined}
      />
      {#if picked !== null && "refusal" in picked}
        <Field.Error>{picked.refusal}</Field.Error>
      {/if}
      {#if tooLong !== null}<Field.Error id="{id}-limit">{tooLong}</Field.Error>{/if}
      <Field.Description role="status">{picked !== null && "loaded" in picked ? picked.loaded : ""}</Field.Description>
    </Field.Field>
    <Dialog.Footer>
      <Dialog.Close>
        {#snippet child({ props })}
          <Button {...props} type="button" variant="outline">Cancel</Button>
        {/snippet}
      </Dialog.Close>
      <Button type="button" disabled={tooLong !== null} onclick={apply}>Apply to card</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
