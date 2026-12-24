<script lang="ts">
  // Your pictures, newest first with the avatar first. A picture is private until a card uses it. Adding sends the file to
  // POST /me/images first; with script off a plain form posts there and comes back with ?added or ?error. A tile opens
  // its picture via ?open=<file>. Delete always asks first.
  import { asOpened } from "#lib/shell/opened-for.ts";
  import { tick } from "svelte";
  import { enhance } from "$app/forms";
  import { messageOf, readErrorParam } from "#lib/errors/index.ts";
  import { PICTURE_TYPES, uploadPicture } from "#lib/image-library/upload.ts";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Badge } from "@unset-sh/ui/components/ui/badge/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Empty from "@unset-sh/ui/components/ui/empty/index.js";
  import AvatarPicker from "#lib/components/avatar/avatar-picker.svelte";
  import IconButton from "#lib/components/icon-button.svelte";
  import MemberAvatar from "#lib/components/avatar/member-avatar.svelte";
  import LoadProblem from "#lib/components/load-problem/load-problem.svelte";
  import PictureViewer from "#lib/image-library/picture-viewer.svelte";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();

  type Picture = NonNullable<typeof data.pictures>[number];

  /** The picture's file, drawn through one of its records (each names the same file). */
  const fileOf = (picture: Picture) => {
    const [record] = picture.records;
    return record === undefined
      ? ""
      : resolve("/images/[did]/[rkey]/[cid]", { did: data.did, rkey: record.rkey, cid: record.cid });
  };
  const isAvatar = (picture: Picture) => data.avatar !== null && picture.file === data.avatar;
  const unused = (picture: Picture) => picture.uses.length === 0 && !isAvatar(picture);
  /** Whether the API found that nothing public names its file. Without that the page does not call it private. */
  const isPrivate = (picture: Picture) => picture.private === true;
  /** Nothing public shows it, and it is still in the public repo: the page job tries again, unless the picture `stays`. */
  const leftPublic = (picture: Picture) =>
    picture.deleting === undefined &&
    !isAvatar(picture) &&
    picture.records.some((record) => record.store === "public") &&
    picture.uses.every((use) => use.store === "private");
  const day = (iso: string) => new Date(iso).toLocaleDateString("en", { dateStyle: "medium", timeZone: "UTC" });
  const KINDS: Record<string, string> = {
    pictures: "Pictures card",
    article: "Article cover",
    projects: "Projects card",
    document: "Text card",
  };
  const cards = (count: number) => (count === 1 ? "1 card" : `${count} cards`);
  const usage = (picture: Picture) =>
    [isAvatar(picture) && "your avatar", picture.uses.length > 0 && `on ${cards(picture.uses.length)}`]
      .filter(Boolean)
      .join(", ") || "not used";

  type Held = { readonly again: boolean; readonly reason: string };
  /** What became of a deletion that is not done: hidden already, and what happens next. */
  function heldText({ again, reason }: Held): string {
    const hidden = "unset shows this picture to nobody else.";
    if (reason === "card_kept")
      return `${hidden} A card's text points at it in a way unset can't remove, so it shows that card to nobody else either. Edit the card's text, then delete the picture again.`;
    if (reason === "page_gone")
      return `${hidden} Your page isn't there, so unset can't delete it yet. Open Settings › Privacy and choose who can see your page: unset then deletes the picture.`;
    if (reason === "scope_missing")
      return `${hidden} To delete it, unset needs a fresh sign-in. Sign in again, then delete it again.`;
    if (reason === "session_ended")
      return `${hidden} unset is no longer connected to your account's server, so it deletes the picture after you reconnect.`;
    return again
      ? `${hidden} Your account provider hasn't deleted it yet, so unset keeps trying.`
      : `${hidden} Your account provider refused to delete it. Delete it again, or show it again.`;
  }

  const PAGE_SIZE = 60;
  const MAX_SHOWN = 6000;
  const here = resolve("/(app)/me/pictures");
  // A delete asking first answers the picture it asks about: the post's own address has no `open`, so the picture
  // stays open from the answer, with or without the page's script.
  const asking = $derived(form !== null && "confirming" in form ? form.confirming : undefined);
  const open = $derived(page.url.searchParams.get("open") ?? asking ?? null);
  const selected = $derived(data.pictures?.find((picture) => picture.file === open));
  const confirming = $derived(selected !== undefined && asking === selected.file);
  const plainError = $derived(readErrorParam(page.url.search));
  const error = $derived(
    form !== null && "error" in form ? form.error : plainError === null ? null : messageOf(plainError),
  );
  const addedNow = $derived((form !== null && "added" in form) || page.url.searchParams.has("added"));
  /** How many picture tiles are drawn; "Show more" asks for the next page (?shown=), which works with no script. */
  const limit = $derived(
    Math.min(Math.max(Number(page.url.searchParams.get("shown")) || PAGE_SIZE, PAGE_SIZE), MAX_SHOWN),
  );
  const moreHref = $derived(
    `${here}?shown=${limit + PAGE_SIZE}${page.url.searchParams.has("open") && open !== null ? `&open=${encodeURIComponent(open)}` : ""}`,
  );
  const panelOpen = $derived(selected !== undefined || open === "avatar");

  const avatarSrc = $derived(
    data.avatar === null ? null : `${resolve("/avatars/[did]", { did: data.did })}?v=${data.avatar}`,
  );
  const slides = $derived([
    ...(avatarSrc === null ? [] : [{ key: "avatar", src: avatarSrc, width: 1024, height: 1024 }]),
    ...(data.pictures ?? []).map((picture) => ({
      key: picture.file,
      src: fileOf(picture),
      width: picture.width,
      height: picture.height,
    })),
  ]);
  let viewing = $state(false);
  let viewStart = $state(0);
  function view(key: string): void {
    viewStart = Math.max(
      0,
      slides.findIndex((slide) => slide.key === key),
    );
    viewing = true;
  }

  let chooser = $state<HTMLInputElement | null>(null);
  let addForm = $state<HTMLFormElement | null>(null);
  let draft = $state("");
  let adding = $state<string | null>(null);
  let addFailure = $state<string | null>(null);

  /** Sends the chosen file as a draft, then keeps it privately through the page's own `add` action. */
  async function added(event: Event & { currentTarget: HTMLInputElement }) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (file === undefined || adding !== null) return;
    adding = file.name;
    addFailure = null;
    const answer = await uploadPicture(file, asOpened(resolve("/(app)/me/images")));
    if (answer.ok) {
      draft = answer.draft;
      await tick();
      addForm?.requestSubmit();
    } else {
      addFailure = answer.message;
      adding = null;
    }
  }

  const tile =
    "focus-visible:ring-ring relative block aspect-square overflow-hidden rounded-lg bg-muted outline-none focus-visible:ring-2 focus-visible:ring-offset-2";
</script>

{#snippet keep(file: string)}
  <form method="POST" autocomplete="off" action={asOpened("?/keep")} use:enhance class="mt-2">
    <input type="hidden" name="file" value={file} />
    <Button type="submit" variant="outline" size="sm">Show it again</Button>
  </form>
{/snippet}

<svelte:head><title>Your pictures · unset</title></svelte:head>

<div class="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6">
  <header class="flex flex-col gap-1">
    <h1 class="text-2xl font-semibold">Your pictures</h1>
    <p class="text-muted-foreground">
      Every picture you added to unset, saved in your own account. A picture stays private until you put it on a card;
      then it is seen by whoever can see that card.
    </p>
    <div class="mt-2 flex flex-wrap items-center gap-3">
      <input
        bind:this={chooser}
        type="file"
        accept={PICTURE_TYPES}
        class="sr-only"
        tabindex={-1}
        aria-hidden="true"
        onchange={added}
      />
      <Button
        type="button"
        size="sm"
        class="noscript:hidden"
        aria-disabled={adding !== null}
        onclick={() => adding === null && chooser?.click()}
        ><Icon name="upload" size={16} />{adding === null ? "Add a picture" : `Adding ${adding}…`}</Button
      >
      <form
        bind:this={addForm}
        method="POST"
        autocomplete="off"
        action={asOpened("?/add")}
        hidden
        use:enhance={() =>
          async ({ update }) => {
            await update();
            adding = null;
          }}
      >
        <input type="hidden" name="draft" value={draft} />
      </form>
      <p class="text-sm text-muted-foreground" role="status">
        {addFailure ?? (addedNow ? "Added to your pictures, privately." : "")}
      </p>
      <noscript>
        <form
          method="POST"
          autocomplete="off"
          action={asOpened(`${resolve("/(app)/me/images")}?then=pictures`)}
          enctype="multipart/form-data"
          class="flex flex-wrap items-center gap-2"
        >
          <input
            type="file"
            name="picture"
            accept={PICTURE_TYPES}
            required
            aria-label="Picture to add"
            class="text-sm"
          />
          <Button type="submit" size="sm"><Icon name="upload" size={16} />Add a picture</Button>
        </form>
        <p class="text-sm text-muted-foreground">
          With JavaScript off, a picture reaches unset with its location and camera details, and unset removes them
          before keeping it. With JavaScript on, your browser removes them before the picture is sent.
        </p>
      </noscript>
    </div>
  </header>

  {#if error !== null}
    <Alert.Root variant="destructive"><Alert.Description>{error}</Alert.Description></Alert.Root>
  {/if}
  {#if data.pictures === null}
    <LoadProblem title="Your pictures couldn't be loaded" />
  {/if}
  {#if form !== null && "deleted" in form}<p role="status">The picture is deleted, and gone from every card.</p>{/if}
  {#if form !== null && "kept" in form}<p role="status">
      The picture is kept, and back on the cards that hold it.
    </p>{/if}
  {#if form !== null && "held" in form && form.held !== undefined}
    <Alert.Root role="status">
      <Alert.Title>Picture not deleted yet</Alert.Title>
      <Alert.Description>
        <p>{heldText(form.held)}</p>
        {@render keep(form.file)}
      </Alert.Description>
    </Alert.Root>
  {/if}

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
          {@const shown = selected}
          <button
            type="button"
            class="group relative cursor-zoom-in rounded-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            onclick={() => view(shown.file)}
          >
            <img
              src={fileOf(shown)}
              alt=""
              width={shown.width}
              height={shown.height}
              class="max-h-80 w-full rounded-lg bg-muted object-contain"
            />
            <span
              class="absolute right-2 bottom-2 flex size-8 items-center justify-center rounded-full border bg-background/90 opacity-80 group-hover:opacity-100"
              ><Icon name="tabler:maximize" size={16} label="View this picture large" /></span
            >
          </button>
          <div class="flex flex-col gap-1">
            <h2 id="picture-title" class="text-lg font-semibold">Added {day(selected.createdAt)}</h2>
            <p class="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span>{selected.width} × {selected.height}</span>
              {#if isPrivate(selected)}<Badge variant="secondary"><Icon name="private" size={16} />Private</Badge>{/if}
            </p>
          </div>
          <div class="flex flex-col gap-1">
            <h3 class="text-sm font-medium">Where it's used</h3>
            {#if unused(selected)}
              <p class="text-sm text-muted-foreground">Not on any card.</p>
            {:else}
              <ul class="m-0 flex list-none flex-col gap-1 p-0 text-sm">
                {#if isAvatar(selected)}<li>Your avatar</li>{/if}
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
            <AvatarPicker chosen={data.avatar !== null} version={data.profileCid} picture={fileOf(selected)} />
            <IconButton
              href={fileOf(selected)}
              download="picture-{selected.createdAt.slice(0, 10)}.webp"
              variant="outline"
              icon="download"
              label="Download this picture"
            />
          </div>
          {#if selected.deleting !== undefined && !(form !== null && "held" in form)}
            <Alert.Root>
              <Alert.Title>Not deleted yet</Alert.Title>
              <Alert.Description>
                <p>
                  unset shows this picture to nobody else.
                  {selected.deleting === "again"
                    ? "Your account provider hasn't deleted it yet, so unset keeps trying."
                    : "It could not be deleted, and unset stopped trying. Delete it again, or show it again."}
                </p>
                {@render keep(selected.file)}
              </Alert.Description>
            </Alert.Root>
          {/if}
          {#if leftPublic(selected)}
            <Alert.Root>
              {#if selected.stays === "read"}
                <Alert.Title>Stays public</Alert.Title>
                <Alert.Description>
                  Another app added this picture. It is larger than unset can move, or in a form it can't read, so unset
                  can't make it private, and anyone can still open it outside unset. If you don't want that, delete it.
                </Alert.Description>
              {:else if selected.stays === "retried"}
                <Alert.Title>Not private yet</Alert.Title>
                <Alert.Description>
                  This picture is still public. The last time unset could read it, it couldn't move it. We'll keep
                  trying.
                </Alert.Description>
              {:else}
                <Alert.Title>Not private yet</Alert.Title>
                <Alert.Description>
                  unset finds no public card that shows this picture, but its file is still public in your account.
                  unset makes it private as soon as it can. If you don't need the picture any more, you can delete it.
                </Alert.Description>
              {/if}
            </Alert.Root>
          {/if}
          <form
            method="POST"
            autocomplete="off"
            action={asOpened("?/delete")}
            use:enhance
            class="flex flex-col gap-3 border-t pt-4"
          >
            <input type="hidden" name="file" value={selected.file} />
            {#each selected.records as record (`${record.store}:${record.rkey}`)}
              <input type="hidden" name="record" value={record.rkey} />
            {/each}
            {#if confirming}
              <input type="hidden" name="confirm" value="yes" />
              <Alert.Root variant="destructive">
                <Icon name="warning" size={16} />
                <Alert.Title>Delete this picture?</Alert.Title>
                <Alert.Description>
                  {#if unused(selected)}
                    It is not on any card. It will be deleted for good.
                  {:else}
                    {#if isAvatar(selected)}It is your avatar, which goes back to your generated one.{/if}
                    {#if selected.uses.length > 0}It will be taken off {cards(selected.uses.length)} that show it.{/if}
                    This can't be undone.
                  {/if}
                </Alert.Description>
              </Alert.Root>
              <div class="flex flex-wrap gap-2">
                <Button type="submit" variant="destructive" size="sm"><Icon name="delete" size={16} />Delete</Button>
                <Button href="{here}?open={selected.file}" variant="outline" size="sm">Keep it</Button>
              </div>
            {:else}
              <IconButton
                type="submit"
                variant="ghost"
                class="text-destructive"
                icon="delete"
                label="Delete this picture"
              />
            {/if}
          </form>
        {:else}
          <h2 id="picture-title" class="text-lg font-semibold">Your avatar</h2>
          <div class="flex items-end gap-4">
            <div class="size-40 overflow-hidden rounded-full">
              <MemberAvatar did={data.did} size={160} avatar={data.avatar} />
            </div>
            <div class="size-28 overflow-hidden rounded-lg">
              <MemberAvatar did={data.did} size={112} avatar={data.avatar} />
            </div>
          </div>
          {#if avatarSrc !== null}
            <Button variant="outline" size="sm" class="self-start" onclick={() => view("avatar")}
              ><Icon name="tabler:maximize" size={16} />View large</Button
            >
          {/if}
          <p class="text-sm text-muted-foreground">
            Your avatar is part of your public page. Choose another, or go back to your generated one.
          </p>
          <AvatarPicker chosen={data.avatar !== null} version={data.profileCid} />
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
        {#if data.avatar !== null}
          <li>
            <a
              href="{here}?open=avatar"
              class={tile}
              aria-current={open === "avatar" ? "true" : undefined}
              aria-label="Your avatar, square"
            >
              <MemberAvatar did={data.did} size={240} avatar={data.avatar} class="size-full" />
            </a>
          </li>
        {/if}
        {#each (data.pictures ?? []).slice(0, limit) as picture (picture.file)}
          <li>
            <a
              href="{here}?open={picture.file}"
              class="{tile} {open === picture.file ? 'ring-2 ring-primary' : ''}"
              aria-current={open === picture.file ? "true" : undefined}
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
                Picture added {day(picture.createdAt)}, {usage(picture)}{isPrivate(picture)
                  ? ", private"
                  : ""}{picture.deleting === undefined ? "" : ", not deleted yet"}
              </span>
              <span class="pointer-events-none absolute inset-x-1 bottom-1 flex gap-1" aria-hidden="true">
                {#if isPrivate(picture)}<Badge variant="secondary"><Icon name="private" size={16} /></Badge>{/if}
                {#if picture.deleting !== undefined}<Badge variant="secondary">Not deleted yet</Badge>
                {:else if unused(picture)}<Badge variant="secondary">Not used</Badge>{/if}
              </span>
            </a>
          </li>
        {/each}
      </ul>
      {#if (data.pictures?.length ?? 0) > limit}
        <p class="mt-4 flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
          Showing {limit} of {data.pictures?.length}.
          <Button href={moreHref} variant="outline" size="sm">Show more</Button>
        </p>
      {/if}
      {#if data.pictures !== null && data.pictures.length === 0}
        <Empty.Root class="mt-4">
          <Empty.Header>
            <Empty.Title>No other pictures yet</Empty.Title>
            <Empty.Description>Add a picture here, or to one of your cards, and it shows up here.</Empty.Description>
          </Empty.Header>
        </Empty.Root>
      {/if}
    </section>
  </div>
</div>

<PictureViewer bind:open={viewing} {slides} start={viewStart} title="Your pictures" />
