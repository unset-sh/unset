<script lang="ts">
  // Your pictures: every picture you added through Unset, read from your PDS, newest first, with your avatar first.
  // A tile opens its picture (?open=<store>:<rkey>, so it works with no script): beside the grid on wide screens,
  // above it on phones. Each picture says where it is used, and offers Use as avatar, Download and Delete; Delete
  // always asks first, naming the cards it will be taken off.
  import { enhance } from "$app/forms";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Badge } from "@unset-sh/ui/components/ui/badge/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Empty from "@unset-sh/ui/components/ui/empty/index.js";
  import AvatarPicker from "#lib/components/avatar/avatar-picker.svelte";
  import MemberAvatar from "#lib/components/avatar/member-avatar.svelte";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();

  type Picture = NonNullable<typeof data.pictures>[number];

  const keyOf = (picture: Pick<Picture, "store" | "rkey">) => `${picture.store}:${picture.rkey}`;
  const fileOf = (picture: Picture) =>
    resolve("/images/[did]/[rkey]/[cid]", { did: data.did, rkey: picture.rkey, cid: picture.cid });
  const day = (iso: string) => new Date(iso).toLocaleDateString("en", { dateStyle: "medium", timeZone: "UTC" });
  const KINDS: Record<string, string> = {
    pictures: "Pictures card",
    article: "Article cover",
    projects: "Projects card",
    document: "Text card",
  };
  const cards = (count: number) => (count === 1 ? "1 card" : `${count} cards`);

  const here = resolve("/(app)/me/pictures");
  const open = $derived(page.url.searchParams.get("open"));
  const selected = $derived(data.pictures?.find((picture) => keyOf(picture) === open));
  const confirming = $derived(
    form !== null && "confirming" in form && form.confirming !== undefined && selected !== undefined
      ? keyOf(form.confirming) === keyOf(selected)
      : false,
  );
  const error = $derived(form !== null && "error" in form ? form.error : data.error);
  const panelOpen = $derived(selected !== undefined || open === "avatar");
  const tile =
    "focus-visible:ring-ring relative block aspect-square overflow-hidden rounded-lg bg-muted outline-none focus-visible:ring-2 focus-visible:ring-offset-2";
</script>

<svelte:head><title>Your pictures · Unset</title></svelte:head>

<div class="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6">
  <header class="flex flex-col gap-1">
    <h1 class="text-2xl font-semibold">Your pictures</h1>
    <p class="text-muted-foreground">
      Every picture you added to Unset, kept on your own PDS. Private pictures are only on cards that you or the people
      you choose can see.
    </p>
  </header>

  {#if error !== null}
    <Alert.Root variant="destructive"><Alert.Description>{error}</Alert.Description></Alert.Root>
  {/if}
  {#if form !== null && "deleted" in form}<p role="status">The picture is deleted, and gone from every card.</p>{/if}

  <div class="grid gap-6 {panelOpen ? 'lg:grid-cols-[minmax(0,1fr)_22rem]' : ''}">
    {#if panelOpen}
      <section
        aria-labelledby="picture-title"
        class="flex flex-col gap-4 self-start rounded-xl border bg-card p-4 lg:sticky lg:top-20 lg:order-2"
      >
        <a href={here} class="flex items-center gap-1 text-sm text-muted-foreground">
          <Icon name="back" size={16} />All pictures
        </a>
        {#if selected !== undefined}
          <img
            src={fileOf(selected)}
            alt=""
            width={selected.width}
            height={selected.height}
            class="max-h-80 w-full rounded-lg bg-muted object-contain"
          />
          <div class="flex flex-col gap-1">
            <h2 id="picture-title" class="text-lg font-semibold">Added {day(selected.createdAt)}</h2>
            <p class="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span>{selected.width} × {selected.height}</span>
              {#if selected.store === "private"}<Badge variant="secondary"
                  ><Icon name="private" size={16} />Private</Badge
                >{/if}
            </p>
          </div>
          <div class="flex flex-col gap-1">
            <h3 class="text-sm font-medium">Where it's used</h3>
            {#if selected.uses.length === 0}
              <p class="text-sm text-muted-foreground">Not on any card.</p>
            {:else}
              <ul class="m-0 flex list-none flex-col gap-1 p-0 text-sm">
                {#each selected.uses as use (`${use.store}:${use.card}`)}
                  <li class="flex items-center gap-2">
                    {KINDS[use.kind] ?? "Card"}
                    {#if use.store === "private"}<span class="text-muted-foreground">(private)</span>{/if}
                  </li>
                {/each}
              </ul>
            {/if}
          </div>
          <div class="flex flex-col gap-2">
            <AvatarPicker chosen={data.avatar !== null} picture={fileOf(selected)} />
            <Button
              href={fileOf(selected)}
              download="picture-{selected.rkey}.webp"
              variant="outline"
              size="sm"
              class="w-fit"><Icon name="download" size={16} />Download</Button
            >
          </div>
          <form method="POST" action="?/delete" use:enhance class="flex flex-col gap-3 border-t pt-4">
            <input type="hidden" name="store" value={selected.store} />
            <input type="hidden" name="rkey" value={selected.rkey} />
            {#if confirming}
              <input type="hidden" name="confirm" value="yes" />
              <Alert.Root variant="destructive">
                <Icon name="warning" size={16} />
                <Alert.Title>Delete this picture?</Alert.Title>
                <Alert.Description>
                  {#if selected.uses.length === 0}
                    It is not on any card. It will be gone from your PDS for good.
                  {:else}
                    It will also be taken off {cards(selected.uses.length)} that show it. This can't be undone.
                  {/if}
                </Alert.Description>
              </Alert.Root>
              <div class="flex flex-wrap gap-2">
                <Button type="submit" variant="destructive" size="sm"><Icon name="delete" size={16} />Delete</Button>
                <Button href="{here}?open={keyOf(selected)}" variant="outline" size="sm">Keep it</Button>
              </div>
            {:else}
              <Button type="submit" variant="ghost" size="sm" class="w-fit text-destructive">
                <Icon name="delete" size={16} />Delete picture
              </Button>
            {/if}
          </form>
        {:else}
          <h2 id="picture-title" class="text-lg font-semibold">Your avatar</h2>
          <div class="size-40 overflow-hidden rounded-full">
            <MemberAvatar did={data.did} size={160} avatar={data.avatar} />
          </div>
          <p class="text-sm text-muted-foreground">
            Your avatar is part of your public profile. Choose another, or go back to your generated one.
          </p>
          <AvatarPicker chosen={data.avatar !== null} />
        {/if}
      </section>
    {/if}

    <section aria-label="All pictures" class="lg:order-1">
      <ul
        class="m-0 grid list-none grid-cols-2 gap-2 p-0 sm:grid-cols-3 sm:gap-3 {panelOpen
          ? 'lg:grid-cols-3'
          : 'lg:grid-cols-4 xl:grid-cols-5'}"
      >
        <li>
          <a
            href="{here}?open=avatar"
            class="{tile} rounded-full"
            aria-current={open === "avatar" ? "true" : undefined}
            aria-label="Your avatar"
          >
            <MemberAvatar did={data.did} size={240} avatar={data.avatar} class="size-full" />
          </a>
        </li>
        {#each data.pictures ?? [] as picture (keyOf(picture))}
          <li>
            <a
              href="{here}?open={keyOf(picture)}"
              class="{tile} {open === keyOf(picture) ? 'ring-2 ring-primary' : ''}"
              aria-current={open === keyOf(picture) ? "true" : undefined}
            >
              <img
                src={fileOf(picture)}
                alt=""
                loading="lazy"
                width={picture.width}
                height={picture.height}
                class="size-full object-cover"
              />
              <span class="sr-only">
                Picture added {day(picture.createdAt)}, {picture.uses.length === 0
                  ? "not on any card"
                  : `on ${cards(picture.uses.length)}`}{picture.store === "private" ? ", private" : ""}
              </span>
              <span class="pointer-events-none absolute inset-x-1 bottom-1 flex gap-1" aria-hidden="true">
                {#if picture.store === "private"}<Badge variant="secondary"><Icon name="private" size={16} /></Badge
                  >{/if}
                {#if picture.uses.length === 0}<Badge variant="secondary">Not used</Badge>{/if}
              </span>
            </a>
          </li>
        {/each}
      </ul>
      {#if data.pictures !== null && data.pictures.length === 0}
        <Empty.Root class="mt-4">
          <Empty.Header>
            <Empty.Title>No pictures yet</Empty.Title>
            <Empty.Description>Pictures you add to your cards show up here.</Empty.Description>
          </Empty.Header>
        </Empty.Root>
      {/if}
    </section>
  </div>
</div>
