<!--
  An embed card: another site's player (#lib/embeds/providers.ts), framed only through Core's outside content gate
  (#lib/components/outside-content), which follows the viewer's choice. An address no known site plays is a plain link.
  The frame is sandboxed and sends only this origin as its referrer (YouTube refuses a frame with none). In the editor
  nothing is framed: the title opens embed-form.svelte.
-->
<script lang="ts">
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
  import OutsideContent from "#lib/components/outside-content/outside-content.svelte";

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
  function apply(edit: ItemEditor<EmbedContent>, content: EmbedContent) {
    edit.onchange(content, { message: "Embed changed" });
    edit.onopen(null);
  }
</script>

<Card.Content data-embed role="group" aria-label={label} class="flex min-h-0 flex-1 flex-col">
  {#if editor !== undefined}
    {@const edit = editor}
    <div class="flex flex-1 flex-col justify-center gap-2 p-4">
      <Card.Title>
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
            refused={edit.problem === undefined ? undefined : { key: edit.problem.field, reason: edit.problem.reason }}
            onapply={(next) => apply(edit, next)}
          />
        </ItemPopover>
      </Card.Title>
    </div>
  {:else if frame !== undefined}
    {@const player = frame}
    <OutsideContent address={card.uri} site={player.site} {title} newTabNote={NEW_TAB_NOTE}>
      {#snippet content()}
        <iframe
          src={player.src}
          {title}
          class="min-h-0 w-full flex-1 border-0"
          loading="lazy"
          referrerpolicy="strict-origin"
          sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
          allow="encrypted-media; fullscreen; picture-in-picture"
          allowfullscreen
        ></iframe>
      {/snippet}
    </OutsideContent>
  {:else}
    <div class="flex flex-1 flex-col justify-center gap-2 p-4">
      <Card.Title>{title}</Card.Title>
      <div class="flex flex-wrap gap-2">
        <Button
          href={card.uri}
          variant="outline"
          rel="external noopener noreferrer nofollow ugc"
          target="_blank"
          aria-describedby={NEW_TAB_NOTE}>Open on its site</Button
        >
      </div>
    </div>
  {/if}
</Card.Content>
{#if editor?.problem !== undefined && editor.open === null}
  <Field.Error>{editor.problem.reason}</Field.Error>
{/if}
