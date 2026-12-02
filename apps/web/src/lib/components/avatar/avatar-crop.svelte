<!--
  Choosing the square of a new picture that becomes the avatar (avatar-picker.svelte): the picture with a 1:1 window,
  moved and zoomed as crop-field.svelte allows, and the circle inside it, so the member sees both frames the avatar
  shows in. Use crops the file itself
  (crop.ts cropFile), since the profile's avatar is a picture with no crop of its own; Cancel or Escape adds nothing.
-->
<script lang="ts">
  import type { Crop } from "#lib/card-board/cards.ts";
  import CropField from "../image-library/crop-field.svelte";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Dialog from "@unset-sh/ui/components/ui/dialog/index.js";

  let { file, onuse, oncancel }: { file: File; onuse: (crop: Crop) => void; oncancel: () => void } = $props();

  let crop = $state<Crop | undefined>(undefined);
</script>

<Dialog.Root open onOpenChange={(open) => !open && oncancel()}>
  <Dialog.Content>
    <Dialog.Header>
      <Dialog.Title>Choose your avatar's square</Dialog.Title>
      <Dialog.Description>Move and zoom the square. The circle shows how it looks in a round frame.</Dialog.Description>
    </Dialog.Header>
    <CropField id="avatar" source={{ file }} {crop} square onchange={(next) => (crop = next)} />
    <Dialog.Footer>
      <Button type="button" variant="outline" onclick={oncancel}>Cancel</Button>
      <Button type="button" disabled={crop === undefined} onclick={() => crop !== undefined && onuse(crop)}
        >Use picture</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
