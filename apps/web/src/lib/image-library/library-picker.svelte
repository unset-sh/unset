<!--
  One button per picture library the editor offers (lib/image-library/libraries.ts): "From your pictures" (GET
  /me/pictures/library), and on a community tab that tab's own pictures. Each opens a dialog of its pictures, newest
  first. Choosing one fetches its stored WebP and hands it on (lib/image-library/chooser.ts): as a LibraryFile for one of
  the member's own, whose draft is made from the picture's own record, or as a file uploaded anew. Needs script.
-->
<script lang="ts">
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Dialog from "@unset-sh/ui/components/ui/dialog/index.js";
  import { LibraryChooser, type Listed, pictureSrc, type Shown } from "#lib/image-library/chooser.ts";
  import { onBroken } from "#lib/components/cards/picture-drawing.ts";
  import { picturesSignIn } from "#lib/image-library/pictures-sign-in.ts";
  import { OWN_PICTURES, type PictureLibrary, pictureLibraries } from "#lib/image-library/libraries.ts";

  let { onpick, disabled = false }: { onpick: (file: File) => void; disabled?: boolean } = $props();

  const offered = pictureLibraries();
  const signIn = picturesSignIn();
  const libraries = $derived(offered());
  const chooser = new LibraryChooser();
  let library = $state.raw<PictureLibrary>(OWN_PICTURES);
  let shown = $state.raw<Shown | null>(null);
  let open = $state(false);
  let status = $state("");

  async function load(chosen: PictureLibrary) {
    library = chosen;
    shown = null;
    status = "Loading pictures…";
    const answer = await chooser.list(chosen);
    if (answer === null) return;
    if ("problem" in answer) {
      status = answer.problem;
      return;
    }
    shown = answer;
    status = answer.pictures.length === 0 ? chosen.empty : "";
  }

  async function pick(from: Shown, picture: Listed) {
    status = "Opening the picture…";
    const file = await chooser.open(from, picture);
    if (file === null) return;
    if ("problem" in file) {
      status = file.problem;
      return;
    }
    open = false;
    status = "";
    onpick(file);
  }
</script>

{#each libraries as each (each.list)}
  <Button
    type="button"
    variant="outline"
    size="sm"
    {disabled}
    onclick={() => {
      open = true;
      void load(each);
    }}><Icon name="carousel" size={16} />{each.button}</Button
  >
{/each}

<Dialog.Root bind:open>
  <Dialog.Content class="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
    <Dialog.Header>
      <Dialog.Title>{library.title}</Dialog.Title>
      <Dialog.Description>{library.description}</Dialog.Description>
    </Dialog.Header>
    {#if shown !== null && shown.pictures.length > 0}
      {@const from = shown}
      <ul class="m-0 grid list-none grid-cols-3 gap-2 p-0 sm:grid-cols-4">
        {#each from.pictures as picture (picture.file)}
          {@const src = pictureSrc(from.did, picture)}
          <li>
            <button
              type="button"
              class="focus-visible:ring-ring relative block aspect-square w-full overflow-hidden rounded-md bg-muted outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
              onclick={() => pick(from, picture)}
            >
              <img
                {src}
                alt=""
                loading="lazy"
                class="size-full object-cover"
                {@attach onBroken(() => signIn?.failed(src))}
              />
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
