<!--
  A contact card: its heading, its words and its buttons, the first one filled. A card one cell wide shows its first
  button alone, as the mockup does. A link is http(s) (the API drops any other, and the page checks again) and opens
  in a new tab; an email
  address becomes a mailto link only when it is one address and nothing else (bodies.ts mailtoHref), else its words.
-->
<script lang="ts">
  import type { CardSize } from "@unset-sh/card-grid";
  import type { CardOf } from "#lib/card-board/cards.ts";
  import { Icon } from "#lib/components/icon/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import { httpHref } from "#lib/components/ui/markdown-body/display-markdown.ts";
  import { contactButton, mailtoHref } from "./bodies.ts";

  let { card, size }: { card: CardOf<"contact">; size: CardSize } = $props();

  const buttons = $derived(size.w === 1 ? card.buttons.slice(0, 1) : card.buttons);
</script>

{#if card.heading !== undefined || card.text !== undefined}
  <Card.Header>
    {#if card.heading !== undefined}<Card.Title>{card.heading}</Card.Title>{/if}
    {#if card.text !== undefined}<Card.Description>{card.text}</Card.Description>{/if}
  </Card.Header>
{/if}
{#if buttons.length > 0}
  <Card.Footer class="mt-auto flex flex-wrap gap-2">
    {#each buttons as button, index (index)}
      {@const { label, icon } = contactButton(button)}
      {@const href = button.type === "email" ? mailtoHref(button.address) : httpHref(button.uri)}
      {@const variant = index === 0 ? "default" : "outline"}
      {#if href === undefined}
        <span>{label}</span>
      {:else if button.type === "email"}
        <Button {href} {variant}><Icon name={icon} size={16} />{label}</Button>
      {:else}
        <Button {href} {variant} rel="external noopener noreferrer" target="_blank"
          ><Icon name={icon} size={16} />{label}</Button
        >
      {/if}
    {/each}
  </Card.Footer>
{/if}
