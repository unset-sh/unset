<!--
  A picture in an item's form (a project's picture, an article's cover): what it holds now, a file field that adds a
  new one, its description, and Remove. Choosing a file sends it at once (ItemEditor `upload`); while it goes the field
  says so, and once added the picture is a draft the form's Done keeps (content.ts DraftImage) and the next save
  publishes. The page cannot draw a picture (its CSP allows no blob: image), so a draft shows its file's name and size,
  and a picture already saved shows its description. Why a file was not added shows under the field. The
  description is held as typed; the form trims it on Done (content.ts withAlt).
-->
<script lang="ts">
  import { untrack } from "svelte";
  import { altError, draftUse, type ImageWrite, isDraftImage, PICTURES_LIMITS } from "#lib/card-board/content.ts";
  import { fileSize, PICTURE_TYPES, type Uploaded } from "#lib/card-board/upload.ts";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Field from "#lib/components/ui/field/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Textarea } from "#lib/components/ui/textarea/index.js";
  import PictureProblem from "./picture-problem.svelte";

  let {
    id,
    label,
    use = $bindable(),
    checked,
    refused,
    upload,
    uploaded,
  }: {
    /** The base of the field's ids. */
    id: string;
    /** What the picture is to its item ("Picture", "Cover"). */
    label: string;
    /** The picture, or undefined for none. */
    use: ImageWrite | undefined;
    /** Done was pressed: the description says what is wrong with it. */
    checked: boolean;
    /** Why the last save refused this picture, while it is the one that save sent. */
    refused?: string | undefined;
    upload: (file: File) => Promise<Uploaded>;
    uploaded: (draft: string) => { readonly name: string; readonly size: number } | undefined;
  } = $props();

  let files = $state<FileList | null>(null);
  let sending = $state<string | null>(null);
  let failure = $state<Extract<Uploaded, { ok: false }> | null>(null);
  /** The picture when the form opened: what the last save sent, while its refusal shows. */
  const opened = untrack(() => use);
  const file = $derived(use !== undefined && isDraftImage(use) ? uploaded(use.draft) : undefined);
  const altProblem = $derived(checked && use !== undefined ? altError(use.alt) : undefined);
  const stillRefused = $derived(refused !== undefined && use === opened ? refused : undefined);

  async function add(chosen: File) {
    sending = chosen.name;
    failure = null;
    const answer = await upload(chosen);
    sending = null;
    files = null;
    if (!answer.ok) {
      failure = answer;
      return;
    }
    use = { ...draftUse(answer.draft), alt: use?.alt ?? "" };
  }
</script>

<Field.Set>
  <Field.Legend variant="label">{label}</Field.Legend>
  {#if use !== undefined}
    <Field.Description id="{id}-now">
      {#if file !== undefined}
        Added {file.name}, {fileSize(file.size)}. It is published when you save.
      {:else if isDraftImage(use)}
        Added a picture. It is published when you save.
      {:else}
        {use.alt.trim() === "" ? "A picture without a description." : `A picture: ${use.alt}`}
      {/if}
    </Field.Description>
  {/if}
  <Field.Field data-invalid={failure !== null || stillRefused !== undefined || undefined}>
    <Field.Label for="{id}-file"
      >{use === undefined ? `Add a ${label.toLowerCase()}` : `Replace the ${label.toLowerCase()}`}</Field.Label
    >
    <Input
      id="{id}-file"
      type="file"
      accept={PICTURE_TYPES}
      bind:files
      disabled={sending !== null}
      aria-describedby="{id}-file-hint{failure === null ? '' : ` ${id}-file-error`}"
      onchange={() => {
        const chosen = files?.[0];
        if (chosen !== undefined) void add(chosen);
      }}
    />
    <Field.Description id="{id}-file-hint" aria-live="polite">
      {sending === null ? "A JPEG, PNG, WebP or AVIF, up to 30 MB." : `Adding ${sending}…`}
    </Field.Description>
    {#if failure !== null}<PictureProblem id="{id}-file-error" message={failure.message} signIn={failure.signIn} />{/if}
    {#if stillRefused !== undefined}<Field.Error>{stillRefused}</Field.Error>{/if}
  </Field.Field>
  {#if use !== undefined}
    {@const current = use}
    <Field.Field data-invalid={altProblem !== undefined || undefined}>
      <Field.Label for="{id}-alt">Description</Field.Label>
      <Textarea
        id="{id}-alt"
        maxlength={PICTURES_LIMITS.alt.bytes}
        value={current.alt}
        oninput={(event) => (use = { ...current, alt: event.currentTarget.value })}
        aria-invalid={altProblem !== undefined || undefined}
        aria-describedby="{id}-alt-hint{altProblem === undefined ? '' : ` ${id}-alt-error`}"
      />
      <Field.Description id="{id}-alt-hint">What the picture shows, for people who can't see it.</Field.Description>
      {#if altProblem !== undefined}<Field.Error id="{id}-alt-error">{altProblem}</Field.Error>{/if}
    </Field.Field>
    <div>
      <Button type="button" variant="outline" size="sm" onclick={() => (use = undefined)}
        >Remove {label.toLowerCase()}</Button
      >
    </div>
  {/if}
</Field.Set>
