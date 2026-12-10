<script lang="ts">
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Dialog from "@unset-sh/ui/components/ui/dialog/index.js";
  import { CARD_KINDS, type KIND_ORDER } from "#lib/components/cards/registry.ts";

  let {
    open = $bindable(),
    kinds,
    onadd,
    onCloseAutoFocus,
  }: {
    open: boolean;
    /** The kinds this page adds, in the registry's order. */
    kinds: readonly (typeof KIND_ORDER)[number][];
    onadd: (kind: (typeof KIND_ORDER)[number]) => void;
    onCloseAutoFocus: (event: Event) => void | Promise<void>;
  } = $props();
</script>

{#snippet kindRow(kind: (typeof KIND_ORDER)[number])}
  {@const { icon, name, description } = CARD_KINDS[kind]}
  <Icon name={icon} />
  <span class="flex min-w-0 flex-col">
    <span class="font-semibold">{name}</span>
    <span class="truncate text-sm font-normal text-muted-foreground">{description}</span>
  </span>
{/snippet}

<Dialog.Root bind:open>
  <Dialog.Content {onCloseAutoFocus}>
    <Dialog.Header>
      <Dialog.Title>Add a card</Dialog.Title>
      <Dialog.Description>
        Pick a type. It appears on the page as a draft; change its size and style there, then save.
      </Dialog.Description>
    </Dialog.Header>
    <!-- Brand has no list-row recipe, so each kind is a ghost Button laid out as a row: icon, name, description. -->
    <div class="grid gap-1">
      {#each kinds as kind (kind)}
        <Button
          type="button"
          variant="ghost"
          class="h-auto justify-start gap-3 py-2 text-left"
          onclick={() => onadd(kind)}
        >
          {@render kindRow(kind)}
        </Button>
      {/each}
    </div>
  </Dialog.Content>
</Dialog.Root>
