<!--
  An embed card: another site's player (#lib/embeds/providers.ts), framed only as the viewer chose (page data
  `externalContent`: always, click, or never; click for a visitor). Until it plays, the card shows its title and the site and
  makes no request to that site. Play is a link to this page with `?play=<the card's address>`, so without JavaScript
  the server draws that card framed; with it, the card plays in place. An address no known site plays, and the never
  choice, show a link to the address instead. The frame is sandboxed, sends only this origin as its referrer
  (YouTube refuses a frame with none), and is named by the card's title.

  In the editor (`editor`) nothing is framed: the title is a button that opens the card's form (embed-form.svelte).
-->
<script lang="ts">
  import { page } from "$app/state";
  import type { CardOf } from "#lib/card-board/cards.ts";
  import type { EmbedContent } from "#lib/card-board/content.ts";
  import { frameOf } from "#lib/embeds/providers.ts";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { NEW_TAB_NOTE } from "./bodies.ts";
  import EmbedForm from "./embed-form.svelte";
  import { type ItemEditor, itemId } from "./item-editor.ts";
  import ItemPopover from "./item-popover.svelte";

  let {
    card,
    label,
    editor,
  }: {
    card: CardOf<"embed">;
    label: string;
    editor?: ItemEditor<EmbedContent>;
  } = $props();

  const frame = $derived(frameOf(card.uri));
  const title = $derived(card.title ?? (frame === undefined ? card.uri : `On ${frame.site}`));
  const choice = $derived((page.data as { externalContent?: "always" | "click" | "never" }).externalContent ?? "click");
  let played = $state(false);
  const playing = $derived(
    frame !== undefined &&
      editor === undefined &&
      choice !== "never" &&
      (choice === "always" || played || page.url.searchParams.get("play") === card.uri),
  );
  const playHref = $derived(`?${new URLSearchParams({ play: card.uri })}`);

  function apply(edit: ItemEditor<EmbedContent>, content: EmbedContent) {
    edit.onchange(content, { message: "Embed changed" });
    edit.onopen(null);
  }

  function play(event: MouseEvent) {
    event.preventDefault();
    played = true;
  }
</script>

<Card.Content data-embed role="group" aria-label={label} class="flex min-h-0 flex-1 flex-col">
  {#if playing && frame !== undefined}
    <iframe
      src={frame.src}
      {title}
      class="min-h-0 w-full flex-1 border-0"
      loading="lazy"
      referrerpolicy="strict-origin"
      sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
      allow="encrypted-media; fullscreen; picture-in-picture"
      allowfullscreen
    ></iframe>
  {:else}
    <div class="flex flex-1 flex-col justify-center gap-2 p-4">
      <Card.Title>
        {#if editor !== undefined}
          {@const edit = editor}
          <ItemPopover
            id={itemId(edit, 0)}
            open={edit.open === 0}
            onopen={(open) => edit.onopen(open ? 0 : null)}
            label="Edit embed"
            padding={edit.padding}
            closeFocus={edit.formFocus}
          >
            {#snippet trigger(props)}
              <button
                type="button"
                {...props}
                tabindex={edit.active ? 0 : -1}
                data-editable-item
                data-item
                aria-label="Edit embed: {title}"
              >
                {title}
              </button>
            {/snippet}
            <EmbedForm
              content={edit.content}
              refused={edit.problem === undefined
                ? undefined
                : { key: edit.problem.field, reason: edit.problem.reason }}
              onapply={(next) => apply(edit, next)}
            />
          </ItemPopover>
        {:else}
          {title}
        {/if}
      </Card.Title>
      {#if editor === undefined}
        {#if frame !== undefined && choice !== "never"}
          <Card.Description>Playing it here lets {frame.site} see that you viewed it.</Card.Description>
        {/if}
        <div class="flex flex-wrap gap-2">
          {#if frame !== undefined && choice !== "never"}
            <Button href={playHref} data-sveltekit-noscroll onclick={play}>Play</Button>
          {/if}
          <Button
            href={card.uri}
            variant="outline"
            rel="external noopener noreferrer nofollow ugc"
            target="_blank"
            aria-describedby={NEW_TAB_NOTE}>Open on {frame?.site ?? "its site"}</Button
          >
        </div>
      {/if}
    </div>
  {/if}
</Card.Content>
{#if editor?.problem !== undefined && editor.open === null}
  <Field.Error>{editor.problem.reason}</Field.Error>
{/if}
