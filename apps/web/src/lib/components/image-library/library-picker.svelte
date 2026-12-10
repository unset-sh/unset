<!--
  One button per picture library the editor offers (lib/image-library/libraries.ts): "From your pictures" (GET
  /me/pictures/library), and on a community tab that tab's own pictures. Each opens a dialog of its pictures, newest
  first. Choosing one fetches its stored WebP and hands it on: as a LibraryFile (lib/image-library/upload.ts) for one of
  the member's own, whose draft is made from the picture's own record, or as a file uploaded anew. Needs script.
-->
<script lang="ts">
  import { resolve } from "$app/paths";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Dialog from "@unset-sh/ui/components/ui/dialog/index.js";
  import { isErrorCode, messageOf } from "#lib/errors/index.ts";
  import { OWN_PICTURES, type PictureLibrary, pictureLibraries } from "#lib/image-library/libraries.ts";
  import { LibraryFile } from "#lib/image-library/upload.ts";

  let { onpick, disabled = false }: { onpick: (file: File) => void; disabled?: boolean } = $props();

  const offered = pictureLibraries();
  const libraries = $derived(offered());
  let library = $state.raw<PictureLibrary>(OWN_PICTURES);

  type Listed = { file: string; width: number; height: number; rkey: string; cid: string; private: boolean };

  type Listing = { did: string; pictures: Listed[] };

  let open = $state(false);
  let did = $state("");
  let pictures = $state<Listed[] | null>(null);
  let status = $state("");

  const src = (picture: Listed) => resolve("/images/[did]/[rkey]/[cid]", { did, rkey: picture.rkey, cid: picture.cid });

  /** Loads the chosen library's pictures; an answer for a library no longer chosen is dropped. */
  async function load() {
    const asked = library;
    status = "Loading pictures…";
    pictures = null;
    const response = await fetch(asked.list, { redirect: "manual" }).catch(() => null);
    const code = response?.ok === false ? (await response.text().catch(() => "")).trim() : "";
    const body = response?.ok === true ? ((await response.json().catch(() => null)) as Listing | null) : null;
    if (library !== asked) return;
    if (body === null) {
      status = messageOf(isErrorCode(code) ? code : "pictures.unavailable");
      return;
    }
    did = body.did;
    pictures = body.pictures;
    status = pictures.length === 0 ? library.empty : "";
  }

  async function pick(picture: Listed) {
    const from = library;
    status = "Opening the picture…";
    const response = await fetch(src(picture)).catch(() => null);
    const blob = response?.ok === true ? await response.blob().catch(() => null) : null;
    if (library !== from) return;
    if (blob === null) {
      status = messageOf("picture.unavailable");
      return;
    }
    open = false;
    status = "";
    onpick(
      from.own
        ? new LibraryFile(blob, { rkey: picture.rkey, cid: picture.cid })
        : new File([blob], "Picture from this page", { type: "image/webp" }),
    );
  }
</script>

{#each libraries as each (each.list)}
  <Button
    type="button"
    variant="outline"
    size="sm"
    {disabled}
    onclick={() => {
      library = each;
      open = true;
      void load();
    }}><Icon name="carousel" size={16} />{each.button}</Button
  >
{/each}

<Dialog.Root bind:open>
  <Dialog.Content class="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
    <Dialog.Header>
      <Dialog.Title>{library.title}</Dialog.Title>
      <Dialog.Description>{library.description}</Dialog.Description>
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
