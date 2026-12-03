<!--
  One request someone made of the member (a follow, a friend, a message, a community join), answered where it stands:
  the person, what they ask, and the app's own answer controls; once answered, the outcome replaces the controls.
  It only lays out brand's Item (shadcn-svelte, styled by brand): the app owns the forms, the avatar and the copy, so
  web and chat answer the same way while each keeps its own data. The status line is always in the page, so a change
  of its text is read out; a region inserted already filled often is not.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import * as Item from "#lib/components/ui/item/index.js";

  let {
    name,
    detail,
    href,
    media,
    actions,
    status = null,
  }: {
    /** The person asking, as the app names them. */
    name: string;
    /** What they ask, in a sentence: "Wants to follow you." */
    detail: string;
    /** Their page, when the app has one to open. */
    href?: string;
    /** Their avatar. */
    media?: Snippet;
    /** The answer controls, shown until `status` is set. */
    actions?: Snippet;
    /** The outcome once answered ("You approved River."), or null while it waits. */
    status?: string | null;
  } = $props();
</script>

<Item.Root variant="outline">
  {#if media}<Item.Media>{@render media()}</Item.Media>{/if}
  <Item.Content>
    <Item.Title>
      {#if href}<a {href}>{name}</a>{:else}{name}{/if}
    </Item.Title>
    <Item.Description>{detail}</Item.Description>
    <p role="status" class="m-0 text-sm empty:hidden">{status ?? ""}</p>
  </Item.Content>
  {#if actions && status === null}<Item.Actions>{@render actions()}</Item.Actions>{/if}
</Item.Root>
