<!--
  A contact card: its heading, its words and its buttons, the first one filled. A card one cell wide shows its first
  button alone, as the mockup does. A link is http(s) (the API drops any other, and the page checks again) and opens
  in a new tab, which it says (NEW_TAB_NOTE); an email address becomes a mailto link only when it is one address and
  nothing else (bodies.ts mailtoHref), else its words. The card is a group named by its label.
-->
<script lang="ts">
  import type { CardSize } from "@unset-sh/card-grid";
  import type { CardOf } from "#lib/card-board/cards.ts";
  import { Icon } from "#lib/components/icon/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import { httpHref } from "#lib/components/ui/markdown-body/display-markdown.ts";
  import { contactButton, mailtoHref, NEW_TAB_NOTE } from "./bodies.ts";

  let { card, label, size }: { card: CardOf<"contact">; label: string; size: CardSize } = $props();

  const buttons = $derived(size.w === 1 ? card.buttons.slice(0, 1) : card.buttons);
</script>

<!-- The group keeps the card's own spacing (brand's --card-spacing) between its header and its buttons. -->
<div role="group" aria-label={label} class="flex min-h-0 flex-1 flex-col gap-(--card-spacing)">
  {#if card.heading !== undefined || card.text !== undefined}
    <Card.Header>
      {#if card.heading !== undefined}<Card.Title>{card.heading}</Card.Title>{/if}
      {#if card.text !== undefined}<Card.Description>{card.text}</Card.Description>{/if}
    </Card.Header>
  {/if}
  {#if buttons.length > 0}
    <Card.Footer class="mt-auto flex flex-wrap gap-2">
      {#each buttons as button, index (index)}
        {@const { label: words, icon } = contactButton(button)}
        {@const href = button.type === "email" ? mailtoHref(button.address) : httpHref(button.uri)}
        {@const variant = index === 0 ? "default" : "outline"}
        {#if href === undefined}
          <span>{words}</span>
        {:else if button.type === "email"}
          <Button {href} {variant}><Icon name={icon} size={16} />{words}</Button>
        {:else}
          <Button {href} {variant} rel="external noopener noreferrer" target="_blank" aria-describedby={NEW_TAB_NOTE}
            ><Icon name={icon} size={16} />{words}</Button
          >
        {/if}
      {/each}
    </Card.Footer>
  {/if}
</div>
