<!--
  A code card's editor: its file name, its language and its code, in a dialog as wide as "Edit as Markdown"
  (markdown-dialog.svelte), since code wants the width of a page and a popover does not have it. The code sits in a
  plain text box, which brand's source recipe (data-source) draws monospace. The language is Automatic unless the
  member picks one: none is saved, and the card is highlighted as its file name's extension says (highlighter.ts
  languageOfFile), which the choice names. A language the card holds that this list does not know stays offered as it
  is, so opening the dialog never changes it. Nothing reaches the card until Done, which hands back the content the
  fields make (content.ts codeOf) when they differ from what it held (nothing, when the member changed nothing, so
  nothing is announced), or says what is wrong next to each field and puts focus on the first; Cancel and
  Escape leave the card as it was. A field the last save refused shows why under it while it holds the value that was
  refused. Bits UI owns the dialog's focus trap, Escape and ARIA (bits-ui 2.20.6 Dialog); the page decides where focus
  goes after.
-->
<script lang="ts">
  import { tick } from "svelte";
  import {
    CODE_LIMITS,
    type CodeContent,
    type CodeFields,
    codeErrors,
    codeFields,
    codeOf,
    sameContent,
  } from "#lib/card-board/content.ts";
  import { LANGUAGES, type Language, languageOfFile } from "#lib/highlight/highlighter.js";
  import { graphemeCount } from "#lib/profile-limits.ts";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Dialog from "@unset-sh/ui/components/ui/dialog/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import * as NativeSelect from "@unset-sh/ui/components/ui/native-select/index.js";
  import { Textarea } from "@unset-sh/ui/components/ui/textarea/index.js";

  let {
    open = $bindable(false),
    onapply,
    onclose,
  }: {
    open?: boolean;
    /** Replaces the card's content with `content`. */
    onapply: (content: CodeContent) => void;
    /** The dialog has closed; `applied` says whether by Done. The caller moves focus. */
    onclose: (applied: boolean) => void;
  } = $props();

  /** What each language is called in the list. */
  const LANGUAGE_NAMES: Record<Language, string> = {
    bash: "Shell",
    css: "CSS",
    diff: "Diff",
    html: "HTML",
    javascript: "JavaScript",
    json: "JSON",
    jsx: "JSX",
    markdown: "Markdown",
    python: "Python",
    sql: "SQL",
    svelte: "Svelte",
    tsx: "TSX",
    typescript: "TypeScript",
    yaml: "YAML",
  };
  /** A language no reader highlights, which keeps a file name's extension from choosing one. */
  const PLAIN = "text";
  /** The fields in the order the dialog shows them, which is the order Done looks for the first wrong one. */
  const ORDER = ["fileName", "language", "text"] as const satisfies readonly (keyof CodeFields)[];

  const id = $props.id();
  /** What the card held when the dialog opened, whose stored line ends Done keeps if the code is left as it was. */
  let held: CodeContent = { kind: "code", text: "" };
  let opened = $state<CodeFields>({ fileName: "", language: "", text: "" });
  const fields = $state<CodeFields>({ fileName: "", language: "", text: "" });
  let refused = $state<{ key: string | undefined; reason: string } | undefined>();
  /** Done was pressed once: from then on each field says what is wrong with it as the member types. */
  let checked = $state(false);
  let applied = false;
  let box = $state<HTMLTextAreaElement | null>(null);

  const errors = $derived(checked ? codeErrors(fields) : {});
  /** What is wrong with `key`: the member's own check, else why the last save refused the value it still holds. */
  const errorOf = (key: keyof CodeFields) =>
    errors[key] ?? (refused?.key === key && fields[key] === opened[key] ? refused.reason : undefined);
  const count = $derived(open ? graphemeCount(fields.text) : 0);
  /** The language Automatic picks from the file name as it is typed. */
  const automatic = $derived(languageOfFile(fields.fileName.trim()));
  /** A language the card held that the list does not name, kept as a choice of its own. */
  const other = $derived(
    opened.language !== "" && opened.language !== PLAIN && !LANGUAGES.some((name) => name === opened.language)
      ? opened.language
      : undefined,
  );
  const describedBy = (key: keyof CodeFields, ...hints: string[]) =>
    [...hints, errorOf(key) === undefined ? "" : `${id}-${key}-error`].filter((each) => each !== "").join(" ") ||
    undefined;

  /** Opens the dialog on `content`, with why the last save refused it (`refusal`) while it holds what that save sent. */
  export function show(content: CodeContent, refusal?: { key: string | undefined; reason: string }) {
    held = content;
    opened = codeFields(content);
    Object.assign(fields, opened);
    refused = refusal;
    checked = false;
    applied = false;
    open = true;
  }

  /** Done applies the code, or puts focus on the first field that says what is wrong with it, every time. */
  function done(event: SubmitEvent) {
    event.preventDefault();
    checked = true;
    const wrong = codeErrors(fields);
    const first = ORDER.find((key) => wrong[key] !== undefined);
    if (first !== undefined) {
      void tick().then(() => document.getElementById(`${id}-${first}`)?.focus());
      return;
    }
    applied = true;
    const next = codeOf(fields, held);
    // Compared through codeOf on both sides, so the keys are in the same order whatever order the read gave them.
    if (!sameContent(next, codeOf(opened, held))) onapply(next);
    open = false;
  }

  /** The code takes focus first, its caret at the start, as "Edit as Markdown" does. */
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

<Dialog.Root bind:open>
  <!-- The dialog is narrow by default (sm:max-w-md); code wants the width of a page. -->
  <Dialog.Content
    class="sm:max-w-3xl"
    showCloseButton={false}
    onOpenAutoFocus={openFocus}
    onCloseAutoFocus={closeFocus}
  >
    <form class="grid gap-4" novalidate onsubmit={done}>
      <Dialog.Header>
        <Dialog.Title>Edit code</Dialog.Title>
      </Dialog.Header>
      <Field.Group>
        <Field.Field data-invalid={errorOf("fileName") !== undefined || undefined}>
          <Field.Label for="{id}-fileName">File name</Field.Label>
          <Input
            id="{id}-fileName"
            placeholder="headline.css"
            spellcheck="false"
            autocomplete="off"
            maxlength={CODE_LIMITS.fileName.bytes}
            bind:value={fields.fileName}
            aria-invalid={errorOf("fileName") !== undefined || undefined}
            aria-describedby={describedBy("fileName", `${id}-fileName-hint`)}
          />
          <Field.Description id="{id}-fileName-hint">Optional. Shown above the code.</Field.Description>
          {#if errorOf("fileName") !== undefined}
            <Field.Error id="{id}-fileName-error">{errorOf("fileName")}</Field.Error>
          {/if}
        </Field.Field>
        <Field.Field data-invalid={errorOf("language") !== undefined || undefined}>
          <Field.Label for="{id}-language">Language</Field.Label>
          <NativeSelect.Root
            id="{id}-language"
            bind:value={fields.language}
            aria-invalid={errorOf("language") !== undefined || undefined}
            aria-describedby={describedBy("language")}
          >
            <NativeSelect.Option value=""
              >Automatic{automatic === null
                ? ", none from the file name"
                : `: ${LANGUAGE_NAMES[automatic]}`}</NativeSelect.Option
            >
            <NativeSelect.Option value={PLAIN}>Plain text</NativeSelect.Option>
            {#each LANGUAGES as name (name)}
              <NativeSelect.Option value={name}>{LANGUAGE_NAMES[name]}</NativeSelect.Option>
            {/each}
            {#if other !== undefined}
              <NativeSelect.Option value={other}>{other}</NativeSelect.Option>
            {/if}
          </NativeSelect.Root>
          {#if errorOf("language") !== undefined}
            <Field.Error id="{id}-language-error">{errorOf("language")}</Field.Error>
          {/if}
        </Field.Field>
        <Field.Field data-invalid={errorOf("text") !== undefined || undefined}>
          <Field.Label for="{id}-text">Code</Field.Label>
          <!-- Brand's source recipe (data-source) draws it monospace on the sunken surface; it grows with the code up to
               most of the window, then scrolls. -->
          <Textarea
            id="{id}-text"
            bind:ref={box}
            bind:value={fields.text}
            data-source
            class="max-h-[60dvh]"
            spellcheck="false"
            autocapitalize="off"
            autocomplete="off"
            aria-invalid={errorOf("text") !== undefined || undefined}
            aria-describedby={describedBy("text", `${id}-count`)}
          />
          {#if errorOf("text") !== undefined}<Field.Error id="{id}-text-error">{errorOf("text")}</Field.Error>{/if}
        </Field.Field>
      </Field.Group>
      <Dialog.Footer class="flex-row flex-wrap items-center">
        <Field.Description id="{id}-count" class="basis-full sm:basis-auto">
          <span data-count>{count.toLocaleString("en")}</span> of {CODE_LIMITS.text.graphemes.toLocaleString("en")} characters
        </Field.Description>
        <Dialog.Close>
          {#snippet child({ props })}
            <Button {...props} type="button" variant="outline" class="ms-auto">Cancel</Button>
          {/snippet}
        </Dialog.Close>
        <Button type="submit">Done</Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
