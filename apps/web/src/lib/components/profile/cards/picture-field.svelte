<!--
  A picture in an item's form (a project's picture, an article's cover): what it holds now, as two lines (its name or
  description, then its size and whether it is saved), with an icon-only Remove, in brand's data-picture-now row; a file
  field that adds a new one (whose description starts empty, as the old text described another picture); and its
  description. Choosing a file sends it at once (ItemEditor `upload`); while it goes the field says so, and once added
  the picture is a draft the form's Done keeps (content.ts DraftImage) and the next save publishes. The page cannot draw
  a draft (its CSP allows no blob: image), so a draft shows its file's name and size, and a picture already saved is
  drawn in its tile (picture-placeholder.svelte) and named by its description. Why a file was not added shows under the
  field. The description is held as typed; the form trims it on Done (content.ts withAlt). Under it, the crop this use
  shows (crop-field.svelte), when the picture can be drawn: a draft added on this page, or a saved library image.
-->
<script lang="ts">
  import IconButton from "#lib/components/icon-button.svelte";
  import { untrack } from "svelte";
  import {
    altError,
    draftUse,
    type ImageWrite,
    isDraftImage,
    PICTURES_LIMITS,
    withCrop,
  } from "#lib/card-board/content.ts";
  import { drawingOf } from "#lib/image-library/library-image.ts";
  import { fileSize, PICTURE_TYPES, type Uploaded, type UploadedFile } from "#lib/image-library/upload.ts";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import { Textarea } from "@unset-sh/ui/components/ui/textarea/index.js";
  import CropField from "../../image-library/crop-field.svelte";
  import LibraryPicker from "../../image-library/library-picker.svelte";
  import PicturePlaceholder from "./picture-placeholder.svelte";
  import PictureProblem from "./picture-problem.svelte";

  let {
    id,
    label,
    use = $bindable(),
    checked,
    refused,
    owner,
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
    /** The DID of the profile the card is on: only its own library images are drawn (library-image.ts). */
    owner: string;
    upload: (file: File) => Promise<Uploaded>;
    uploaded: (draft: string) => UploadedFile | undefined;
  } = $props();

  let sending = $state<string | null>(null);
  let failure = $state<Extract<Uploaded, { ok: false }> | null>(null);
  /** The picture when the form opened: what the last save sent, while its refusal shows. */
  const opened = untrack(() => use);
  const file = $derived(use !== undefined && isDraftImage(use) ? uploaded(use.draft) : undefined);
  const altProblem = $derived(checked && use !== undefined ? altError(use.alt) : undefined);
  const stillRefused = $derived(refused !== undefined && use === opened ? refused : undefined);

  /** The form closed while a file went: its answer has nowhere to go. */
  let gone = false;
  $effect(() => () => {
    gone = true;
  });

  /** What the field holds now, as brand's two lines: what it is, then whether it is saved. */
  const now = $derived.by((): readonly [string, string] => {
    if (use === undefined) return ["", ""];
    if (file !== undefined) return [file.name, `${fileSize(file.size)} · not saved yet`];
    if (isDraftImage(use)) return ["A new picture", "Not saved yet"];
    return [use.alt.trim() === "" ? "No description" : use.alt, "Saved"];
  });

  /**
   * The file field's value, bound through the gallery's Input (which binds its own `value`): emptied once a file is
   * taken, so choosing the same file again (a retry) is a change too. Set on the element directly, the Input's binding
   * would write the old name back, which a file field refuses.
   */
  let picked = $state("");

  /** Takes the chosen file and empties the field. */
  function chose(event: Event & { currentTarget: HTMLInputElement }) {
    const chosen = event.currentTarget.files?.[0];
    picked = "";
    if (chosen !== undefined && sending === null) void add(chosen);
  }

  /** Sends `chosen`; a new picture starts with no description, since the old one described another picture. */
  async function add(chosen: File) {
    sending = chosen.name;
    failure = null;
    const answer = await upload(chosen);
    if (gone) return;
    sending = null;
    if (!answer.ok) {
      failure = answer;
      return;
    }
    use = draftUse(answer.draft);
  }
</script>

<Field.Set>
  <Field.Legend variant="label">{label}</Field.Legend>
  {#if use !== undefined}
    <!-- Brand's data-picture-now row: the picture's tile, what it is, and Remove. -->
    <div data-picture-now>
      <PicturePlaceholder alt={use.alt} src={drawingOf(use, owner)} crop={use.crop} {label} />
      <p id="{id}-now"><span>{now[0]}</span><span>{now[1]}</span></p>
      <IconButton
        type="button"
        variant="ghost"
        icon="delete"
        label="Remove {label.toLowerCase()}"
        onclick={() => (use = undefined)}
      />
    </div>
  {/if}
  <Field.Field data-invalid={failure !== null || stillRefused !== undefined || undefined}>
    <Field.Label for="{id}-file"
      >{use === undefined ? `Add a ${label.toLowerCase()}` : `Replace the ${label.toLowerCase()}`}</Field.Label
    >
    <Input
      id="{id}-file"
      type="file"
      accept={PICTURE_TYPES}
      disabled={sending !== null}
      aria-describedby="{use === undefined ? '' : `${id}-now `}{id}-file-hint{failure === null
        ? ''
        : ` ${id}-file-error`}"
      bind:value={picked}
      onchange={chose}
    />
    <Field.Description id="{id}-file-hint" aria-live="polite">
      {sending === null ? "A JPEG, PNG, WebP or AVIF, up to 30 MB." : `Adding ${sending}…`}
    </Field.Description>
    <LibraryPicker disabled={sending !== null} onpick={(chosen) => sending === null && void add(chosen)} />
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
    {@const src = drawingOf(current, owner)}
    {#if file !== undefined || src !== undefined}
      <CropField
        {id}
        source={file !== undefined
          ? { file: file.file, pixels: { width: file.width, height: file.height } }
          : { src: src ?? "" }}
        crop={current.crop}
        onchange={(crop) => (use = withCrop(current, crop))}
      />
    {/if}
  {/if}
</Field.Set>
