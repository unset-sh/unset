<!--
  "From your pictures": a button that opens a dialog of the member's pictures (GET /me/pictures/library), newest first;
  choosing one fetches its stored WebP and hands it on as a LibraryFile (lib/image-library/upload.ts), which the
  editor adds as it adds a chosen file, except that the draft is made from the picture's own record instead of a new
  upload. The picture keeps its file, so a save reuses the record a store already has of it, and copies a private one
  into the repo when a public card uses it (apps/api own-documents.ts publishDrafts). It needs the page's script.
-->
<script lang="ts">
  import { resolve } from "$app/paths";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Dialog from "@unset-sh/ui/components/ui/dialog/index.js";
  import { isErrorCode, messageOf } from "#lib/errors/index.ts";
  import { LibraryFile } from "#lib/image-library/upload.ts";

  let { onpick, disabled = false }: { onpick: (file: LibraryFile) => void; disabled?: boolean } = $props();

  type Listed = { file: string; width: number; height: number; rkey: string; cid: string; private: boolean };

  let open = $state(false);
  let did = $state("");
  let pictures = $state<Listed[] | null>(null);
  let status = $state("");

  const src = (picture: Listed) => resolve("/images/[did]/[rkey]/[cid]", { did, rkey: picture.rkey, cid: picture.cid });

  async function load() {
    status = "Loading your pictures…";
    const response = await fetch(resolve("/(app)/me/pictures/library"), { redirect: "manual" }).catch(() => null);
    if (response?.ok !== true) {
      const code = response === null ? "" : (await response.text().catch(() => "")).trim();
      status = messageOf(isErrorCode(code) ? code : "pictures.unavailable");
      return;
    }
    const body = (await response.json()) as { did: string; pictures: Listed[] };
    did = body.did;
    pictures = body.pictures;
    status = pictures.length === 0 ? "No pictures yet. Add one from your device instead." : "";
  }

  async function pick(picture: Listed) {
    status = "Opening the picture…";
    const response = await fetch(src(picture)).catch(() => null);
    const blob = response?.ok === true ? await response.blob().catch(() => null) : null;
    if (blob === null) {
      status = messageOf("picture.unavailable");
      return;
    }
    open = false;
    status = "";
    onpick(new LibraryFile(blob, { rkey: picture.rkey, cid: picture.cid }));
  }
</script>

<Button
  type="button"
  variant="outline"
  size="sm"
  {disabled}
  onclick={() => {
    open = true;
    void load();
  }}><Icon name="carousel" size={16} />From your pictures</Button
>

<Dialog.Root bind:open>
  <Dialog.Content class="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
    <Dialog.Header>
      <Dialog.Title>Your pictures</Dialog.Title>
      <Dialog.Description
        >Choose one to use here. A private picture becomes visible to whoever can see this card.</Dialog.Description
      >
    </Dialog.Header>
    {#if pictures !== null && pictures.length > 0}
      <ul class="m-0 grid list-none grid-cols-3 gap-2 p-0 sm:grid-cols-4">
        {#each pictures as picture (picture.file)}
          <li>
            <button
              type="button"
              class="focus-visible:ring-ring relative block aspect-square w-full overflow-hidden rounded-md bg-muted outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
              onclick={() => pick(picture)}
            >
              <img src={src(picture)} alt="" loading="lazy" class="size-full object-cover" />
              <span class="sr-only">Use this picture{picture.private ? " (private for now)" : ""}</span>
              {#if picture.private}
                <span class="absolute right-1 bottom-1 rounded bg-background/80 p-0.5" aria-hidden="true"
                  ><Icon name="private" size={16} /></span
                >
              {/if}
            </button>
          </li>
        {/each}
      </ul>
    {/if}
    <p class="text-sm text-muted-foreground" role="status">{status}</p>
  </Dialog.Content>
</Dialog.Root>
