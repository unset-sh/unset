<script lang="ts">
  // Your bookmarks: pages, communities, cards and links you saved, or a plugin saved for you, newest first. Only you see
  // this list, and nobody is told when you save their page. It does not say whether you can still see a card: opening one
  // does, by its key, so its address is in no link. Each row has a plain form to remove it, so the page works with no
  // script.
  import { asOpened } from "#lib/shell/opened-for.ts";
  import { enhance } from "$app/forms";
  import { resolve } from "$app/paths";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Empty from "@unset-sh/ui/components/ui/empty/index.js";
  import * as Item from "@unset-sh/ui/components/ui/item/index.js";
  import MemberAvatar from "#lib/components/avatar/member-avatar.svelte";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import IconButton from "#lib/components/icon-button.svelte";
  import { focus, keepFocus } from "#lib/components/keep-focus.ts";
  import { NEW_TAB_NOTE } from "#lib/components/cards/bodies.ts";
  import { cardAnchor, recordField } from "#lib/bookmarks/subject.ts";
  import OfficialBadge from "#lib/profile/official-badge.svelte";
  import { profileName, profilePath } from "#lib/profile/path.ts";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  type Bookmark = (typeof data.bookmarks)[number];

  const nameOf = (bookmark: Bookmark) =>
    bookmark.owner === undefined || bookmark.did === undefined
      ? bookmark.did === undefined || bookmark.kind === "record"
        ? bookmark.subject
        : "Something you saved"
      : profileName({ did: bookmark.did, ...bookmark.owner });
  const whatOf = (bookmark: Bookmark) => {
    if (bookmark.kind === "link") return "A link";
    if (bookmark.kind === "record") return "A record on the network";
    if (bookmark.kind === "other") return "Saved by another app. unset can't open it.";
    if (bookmark.owner === undefined || bookmark.did === undefined) return "No longer available";
    const owner = profileName({
      did: bookmark.did,
      ...(bookmark.owner.handle === undefined ? {} : { handle: bookmark.owner.handle }),
      ...(bookmark.owner.lastHandle === undefined ? {} : { lastHandle: bookmark.owner.lastHandle }),
    });
    if (bookmark.kind === "community") return `Community · ${owner}`;
    if (bookmark.kind === "card") return `A card on ${owner}'s page`;
    return `Page · ${owner}`;
  };
  /** The part of the owner's page a card or a protected page opens with: the page then says if it is not there now. */
  const placeOf = (bookmark: Bookmark) =>
    bookmark.kind === "card"
      ? `?bookmark=${bookmark.key}#${cardAnchor(bookmark.subject)}`
      : bookmark.protected
        ? `?bookmark=${bookmark.key}`
        : "";
  const savedOn = (iso: string) =>
    iso === "" ? "" : ` · Saved ${new Date(iso).toLocaleDateString("en", { dateStyle: "medium", timeZone: "UTC" })}`;
</script>

<svelte:head><title>Bookmarks · unset</title></svelte:head>

<div class="mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 py-6 sm:px-6">
  <header class="flex flex-col gap-1">
    <h1 class="text-2xl font-semibold">Bookmarks</h1>
    <p class="text-muted-foreground">
      Pages, communities and cards you saved to find again, and what your plugins saved for you. Only you see this list,
      and nobody is told when you save their page.
    </p>
  </header>

  {#if form?.error}<Alert.Root variant="destructive" tabindex={-1} {@attach focus}
      ><Alert.Description>{form.error}</Alert.Description></Alert.Root
    >{/if}
  <!-- Always on the page, so the change is read out. -->
  <p role="status" class="sr-only">{form && "removed" in form ? form.removed : ""}</p>

  {#if data.bookmarks.length === 0}
    <Empty.Root>
      <Empty.Header>
        <Empty.Title>{data.paged ? "No more bookmarks" : "Nothing saved yet"}</Empty.Title>
        <Empty.Description>
          Use the bookmark button on someone's page or a community, and it shows up here.
        </Empty.Description>
      </Empty.Header>
    </Empty.Root>
  {:else}
    <ul class="flex flex-col gap-2" aria-label="Your bookmarks">
      {#each data.bookmarks as bookmark (bookmark.key)}
        {@const name = nameOf(bookmark)}
        <li>
          <Item.Root variant="outline">
            {#if bookmark.did === undefined}
              <Item.Media variant="icon"><Icon name="link" /></Item.Media>
            {:else}
              <Item.Media>
                <MemberAvatar did={bookmark.did} size={40} avatar={bookmark.owner?.avatar ?? null} />
              </Item.Media>
            {/if}
            <Item.Content class="min-w-0">
              <Item.Title class="min-w-0">
                {#if bookmark.kind === "link"}
                  <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- another site's address -->
                  <a
                    href={bookmark.subject}
                    rel="external noopener noreferrer nofollow ugc"
                    target="_blank"
                    aria-describedby={NEW_TAB_NOTE}
                    class="truncate">{name}</a
                  >
                {:else if bookmark.kind === "record"}
                  <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- an at:// address, not a page here -->
                  <a href={bookmark.subject} class="truncate font-mono text-sm">{name}</a>
                {:else if bookmark.owner === undefined || bookmark.did === undefined}
                  <span class="text-muted-foreground truncate">{name}</span>
                {:else if bookmark.kind === "community"}
                  <a
                    href={resolve("/(app)/communities/[actor=actor]", { actor: bookmark.owner.handle ?? bookmark.did })}
                    class="truncate">{name}</a
                  >
                {:else}
                  <a
                    href="{resolve('/(app)/@[actor=actor]', {
                      actor: profilePath({ did: bookmark.did, ...bookmark.owner }).slice(2),
                    })}{placeOf(bookmark)}"
                    class="truncate">{name}</a
                  ><OfficialBadge did={bookmark.did} />
                {/if}
              </Item.Title>
              <Item.Description>
                {whatOf(bookmark)}{savedOn(bookmark.createdAt)}
              </Item.Description>
            </Item.Content>
            <Item.Actions>
              <form
                method="POST"
                autocomplete="off"
                action={asOpened(data.cursor === null ? "?/remove" : `?/remove&cursor=${data.cursor}`)}
                use:enhance={keepFocus}
              >
                {#each bookmark.records as record (record.key)}
                  <input type="hidden" name="record" value={recordField(record)} />
                {/each}
                <IconButton
                  type="submit"
                  variant="ghost"
                  icon="delete"
                  label="Remove {bookmark.kind === 'card' ? `the card on ${name}'s page` : name} from your bookmarks"
                />
              </form>
            </Item.Actions>
          </Item.Root>
        </li>
      {/each}
    </ul>
  {/if}
  {#if data.next !== null || data.paged}
    <nav class="flex gap-3" aria-label="More bookmarks">
      {#if data.paged}<Button variant="outline" href={resolve("/(app)/me/bookmarks")}>Newest</Button>{/if}
      {#if data.next !== null}<Button variant="outline" href="?cursor={data.next}">Older</Button>{/if}
    </nav>
  {/if}
</div>
<p id={NEW_TAB_NOTE} class="sr-only">Opens in a new tab.</p>
