<!--
  A file in a message. While this member's upload runs it shows the file and how much is sent. A picture
  (core INLINE_TYPES) is downloaded, decrypted and checked once it shows, then drawn from a blob: URL with its file
  name as alt text; any other file is a button that does the same on press and saves it under its name. The blob is
  application/octet-stream unless its bytes are the inline picture its message claims, and only then is it drawn.
  Every blob URL is revoked when it is no longer shown, and one made after the message left the page at once.
-->
<script lang="ts">
  import {
    type Attachment,
    type ConversationId,
    type Conversations,
    INLINE_TYPES,
    sizeLabel,
  } from "../../../core/conversations.ts";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";

  let {
    conversations,
    id,
    messageId,
    file,
  }: { conversations: Conversations; id: ConversationId; messageId: string; file: Attachment } = $props();

  let picture: string | null = $state(null);
  let status: "idle" | "loading" | "failed" = $state("idle");
  const uploading = $derived(file.progress !== null);
  // A boolean, so a new view of the same message does not fetch the picture again.
  const inline = $derived(file.image && !uploading);
  const detail = $derived(file.size === null ? "" : ` (${sizeLabel(file.size)})`);

  async function open(): Promise<Blob | null> {
    status = "loading";
    const blob = await conversations.openFile(id, messageId);
    status = blob === null ? "failed" : "idle";
    return blob;
  }

  let shown = true;

  async function show() {
    const blob = await open();
    if (blob === null) return;
    if (!INLINE_TYPES.includes(blob.type)) {
      status = "failed";
      return;
    }
    const url = URL.createObjectURL(blob);
    if (!shown) return URL.revokeObjectURL(url);
    if (picture !== null) URL.revokeObjectURL(picture);
    picture = url;
  }

  async function save() {
    const blob = await open();
    if (blob === null) return;
    const url = URL.createObjectURL(blob);
    const link = Object.assign(document.createElement("a"), { href: url, download: file.name });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  $effect(() => {
    if (inline) void show();
  });

  $effect(() => () => {
    shown = false;
    if (picture !== null) URL.revokeObjectURL(picture);
  });
</script>

{#if uploading}
  <p class="flex items-center gap-2">
    <Icon name={file.image ? "tabler:photo" : "tabler:file"} size={16} />
    <span class="wrap-anywhere">{file.name}</span>
  </p>
  <progress class="mt-1 w-full accent-current" max="1" value={file.progress} aria-label="Uploading {file.name}"
  ></progress>
{:else if file.image && picture !== null}
  <img src={picture} alt={file.name} class="max-h-72 max-w-full rounded-md" />
{:else if file.image && status !== "failed"}
  <p aria-live="polite">Loading {file.name}…</p>
{:else if status === "failed"}
  <p class="flex flex-wrap items-center gap-2">
    <span>{file.name} can't be opened.</span>
    <Button variant="link" size="sm" class="h-auto p-0 text-sm" onclick={file.image ? () => show() : save}
      >Try again</Button
    >
  </p>
{:else}
  <Button
    variant="outline"
    size="sm"
    class="h-auto max-w-full justify-start gap-2 py-1 text-start whitespace-normal"
    disabled={status === "loading"}
    onclick={save}
  >
    <Icon name="tabler:download" size={16} />
    <span class="wrap-anywhere">{file.name}{detail}<span class="sr-only">, download</span></span>
  </Button>
{/if}
