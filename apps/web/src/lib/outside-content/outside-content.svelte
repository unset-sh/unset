<!--
  Core's gate for content another site serves (a player, a live widget, another site's frame, a picture not on Unset's
  own proxy): every such item loads only through it, as the viewer chose (page data `externalContent`: always, click or
  never, #lib/outside-content/choice.ts). Until it loads, nothing is requested from that site. Load is a form posting
  the item's address to the page's `?/outside` action (#lib/server/outside-content.ts), with the page's own query kept,
  so it works without script and a link alone can never load it. With never, only the link to the site and the setting show;
  with null (the member's choice could not be read), only the link to the site.
-->
<script lang="ts">
  import { asOpened } from "#lib/shell/opened-for.ts";
  import type { Snippet } from "svelte";
  import { page } from "$app/state";
  import { resolve } from "$app/paths";
  import { loadedOf, outsideAction, outsideLoads, type OutsideChoice } from "#lib/outside-content/choice.ts";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";

  let {
    address,
    site,
    title,
    poster,
    newTabNote,
    content,
  }: {
    /** The item's own address on its site, which Load posts and "Open on" links to. */
    address: string;
    site: string;
    title: string;
    /** A picture on this origin standing in for the item; anything else is not drawn. */
    poster?: string;
    /** The id of the page's "Opens in a new tab." note. */
    newTabNote?: string;
    /** The item itself, drawn only once it may load. */
    content: Snippet;
  } = $props();

  // A page that does not say, and so has no `?/outside` action, loads nothing.
  const chosen = $derived((page.data as { externalContent?: OutsideChoice | null }).externalContent);
  const choice = $derived(chosen ?? "never");
  // The address Load approved here; a card reused for another item after navigation does not inherit it.
  let approved = $state<string>();
  const loads = $derived(outsideLoads(choice, address, approved ?? loadedOf(page.form)));
  const localPoster = $derived(poster?.startsWith("/") === true && !poster.startsWith("//") ? poster : undefined);

  function load(event: SubmitEvent) {
    event.preventDefault();
    approved = address;
  }
</script>

{#if loads}
  {@render content()}
{:else}
  <div data-outside-content class="flex flex-1 flex-col justify-center gap-2 p-4">
    {#if localPoster !== undefined}
      <img src={localPoster} alt="" class="aspect-video w-full rounded-md object-cover" />
    {/if}
    <p class="leading-none font-semibold">{title}</p>
    <p class="text-muted-foreground text-sm">{site}</p>
    {#if choice !== "never"}
      <p class="text-muted-foreground text-sm">Loading this lets {site} see that you viewed it.</p>
    {/if}
    <div class="flex flex-wrap items-center gap-2">
      {#if choice !== "never"}
        <form method="POST" autocomplete="off" action={asOpened(outsideAction(page.url.search))} onsubmit={load}>
          <input type="hidden" name="address" value={address} />
          <Button type="submit">Load</Button>
        </form>
      {/if}
      <Button
        href={address}
        variant="outline"
        rel="external noopener noreferrer nofollow ugc"
        target="_blank"
        aria-describedby={newTabNote}>Open on {site}</Button
      >
      {#if choice === "never" && chosen !== null}
        <a class="text-sm underline underline-offset-4" href="{resolve('/(app)/settings/privacy')}#external-title"
          >Content from other sites is off</a
        >
      {/if}
    </div>
  </div>
{/if}
