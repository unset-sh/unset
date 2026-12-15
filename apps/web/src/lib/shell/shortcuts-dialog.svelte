<!--
  The list of keyboard shortcuts (#lib/shell/shortcuts.ts), opened with ? or from the command menu, and the switch that
  turns off the shortcuts made of one key.
-->
<script lang="ts">
  import * as Dialog from "@unset-sh/ui/components/ui/dialog/index.js";
  import { Kbd, KbdGroup } from "@unset-sh/ui/components/ui/kbd/index.js";
  import { Label } from "@unset-sh/ui/components/ui/label/index.js";
  import { Switch } from "@unset-sh/ui/components/ui/switch/index.js";
  import { setSingleKeys, shortcutGroups, singleKeysOn, spokenKey } from "#lib/shell/shortcuts.ts";

  let {
    open = $bindable(false),
    modifier,
    signedIn,
  }: { open?: boolean; modifier: string; signedIn: boolean } = $props();

  const groups = $derived(shortcutGroups(modifier, signedIn));
  // Re-read on each open: the parent opens this through bind:open, which onOpenChange does not see.
  let single = $derived(open ? singleKeysOn() : true);
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
    <Dialog.Header>
      <Dialog.Title>Keyboard shortcuts</Dialog.Title>
      <Dialog.Description>Shortcuts work when you are not typing in a field.</Dialog.Description>
    </Dialog.Header>
    <div class="flex flex-col gap-5">
      {#each groups as group (group.heading)}
        <section class="flex flex-col gap-2">
          <h3 class="text-sm font-medium">{group.heading}</h3>
          <dl class="m-0 flex flex-col gap-1.5">
            {#each group.shortcuts as shortcut (shortcut.label)}
              <div class="flex items-center justify-between gap-4 text-sm">
                <dt class="text-muted-foreground">{shortcut.label}</dt>
                <dd class="m-0">
                  <KbdGroup aria-hidden="true">
                    {#each shortcut.keys as key, at (at)}<Kbd>{key}</Kbd>{/each}
                  </KbdGroup>
                  <span class="sr-only">{shortcut.keys.map(spokenKey).join(" ")}</span>
                </dd>
              </div>
            {/each}
          </dl>
        </section>
      {/each}
      <div class="flex items-center justify-between gap-4 border-t pt-4">
        <Label for="single-key-shortcuts" class="flex flex-col items-start gap-1">
          <span>Shortcuts with one key</span>
          <span class="text-xs font-normal text-muted-foreground">
            Turn off if they get in the way of a screen reader or speech input. {modifier} shortcuts still work.
          </span>
        </Label>
        <Switch
          id="single-key-shortcuts"
          checked={single}
          onCheckedChange={(on: boolean) => {
            single = on;
            setSingleKeys(on);
          }}
        />
      </div>
    </div>
  </Dialog.Content>
</Dialog.Root>
