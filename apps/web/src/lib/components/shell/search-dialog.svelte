<!--
  Search: a Command palette (Bits UI Command, styled by brand through shadcn-svelte's command components) in a dialog
  (Alex, 2026-11-26). Composed as brand's command-dialog.svelte composes it (packages/brand/site/gallery/src/lib/
  registry/ui/command/command-dialog.svelte at brand v0.1.1); that file is not copied because it does not type-check
  under web's `exactOptionalPropertyTypes`. Search itself is not built yet, so the list only says it is coming; once it
  is, results come from a server route the caller may use, and the items link to them.
-->
<script lang="ts">
  import Command from "#lib/components/ui/command/command.svelte";
  import CommandEmpty from "#lib/components/ui/command/command-empty.svelte";
  import CommandInput from "#lib/components/ui/command/command-input.svelte";
  import CommandList from "#lib/components/ui/command/command-list.svelte";
  import * as Dialog from "#lib/components/ui/dialog/index.js";
  import { SHELL_TEXT as T } from "#lib/shell/nav.ts";

  let { open = $bindable(false) }: { open?: boolean } = $props();
</script>

<Dialog.Root bind:open>
  <Dialog.Header class="sr-only">
    <Dialog.Title>{T.search}</Dialog.Title>
    <Dialog.Description>{T.searchSoon}</Dialog.Description>
  </Dialog.Header>
  <Dialog.Content class="cn-command-dialog top-1/3 translate-y-0 overflow-hidden p-0" showCloseButton={false}>
    <Command>
      <CommandInput placeholder={T.search} />
      <CommandList>
        <CommandEmpty>{T.searchSoon}</CommandEmpty>
      </CommandList>
    </Command>
  </Dialog.Content>
</Dialog.Root>
