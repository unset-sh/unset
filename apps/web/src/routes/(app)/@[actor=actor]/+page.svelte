<script lang="ts">
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { CARD_TYPES } from "@unset-sh/card-grid";
  import type { PublicCard } from "#lib/card-board/cards.ts";
  import { arrange, type Shown } from "#lib/card-board/layout.ts";
  import CardBoard from "#lib/components/cards/card-board.svelte";
  import ProfileCard from "#lib/components/cards/profile-card.svelte";
  import { NEW_TAB_NOTE } from "#lib/components/cards/bodies.ts";
  import { cardName } from "#lib/components/cards/registry.ts";
  import { messageOf } from "#lib/errors/index.ts";
  import { profilePath } from "#lib/profile/path.ts";
  import ProfileHeader from "#lib/profile/profile-header.svelte";
  import RelationActions from "#lib/profile/relation-actions.svelte";
  import SafetyMenu from "#lib/profile/safety-menu.svelte";
  import ShareButton from "#lib/profile/share-button.svelte";
  import LoadProblem from "#lib/components/load-problem/load-problem.svelte";
  import CardReportMenu from "#lib/report/card-report-menu.svelte";
  import { reportHref, reportItems } from "#lib/report/subjects.ts";
  import BookmarkButton from "#lib/bookmarks/bookmark-button.svelte";
  import { cardAnchor, cardSubject } from "#lib/bookmarks/subject.ts";
  import IconButton from "#lib/components/icon-button.svelte";
  import { Badge } from "@unset-sh/ui/components/ui/badge/index.js";
  import { messageHref } from "#lib/shell/dock.ts";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const rulesOf = (card: PublicCard) => CARD_TYPES[card.kind];
  // What the last follow, friend, block, mute or report did or why it failed, read out from the status line below.
  // A failed report shows in its own dialog.
  const failed = $derived(!!form && "error" in form && form.kind !== "report");
  const status = $derived.by(() => {
    if (!form) return "";
    if ("error" in form) return failed ? form.error : "";
    if ("reported" in form) return "Thanks. Your report was sent to unset's moderators.";
    if (form.kind === "block" && "waiting" in form && form.waiting)
      return `${data.name} is blocked on unset. We're still updating your data server.`;
    if ("waiting" in form && form.waiting)
      return `${form.kind === "follow" ? `You no longer follow ${data.name}` : "This has ended on unset"}. We're still telling your data server.`;
    if (!("on" in form)) return "";
    if (form.kind === "mute") return form.on ? `${data.name} is muted.` : `${data.name} is unmuted.`;
    if (form.kind === "block") return form.on ? `${data.name} is blocked.` : `${data.name} is unblocked.`;
    return "";
  });
  const blocked = $derived(data.relations?.blocked === true);
  // The relationship read can trail a follow or friend request by a while, so the answer to the one just made wins.
  const follow = $derived(form && "state" in form && form.kind === "follow" ? form.state : data.relations?.follow);
  // State and name from the same place: an answer that names no friendship leaves both to the read.
  const friend = $derived(
    form && "state" in form && form.kind === "friend" && (form.state === "none" || form.friendship !== undefined)
      ? { state: form.state, friendship: form.friendship }
      : { state: data.relations?.friend, friendship: data.relations?.friendship },
  );
  // A member the viewer blocked is hidden from them: the server sends no cards until they unblock.
  const placed = $derived(arrange(data.cards, (card) => card.layout ?? null, rulesOf));
  // On any profile but their own, private ones too; the API decides who may be messaged.
  const message = $derived(messageHref({ chat: data.shell.chat, viewer: data.ownActor, did: data.profile.did }));
</script>

<div class="flex flex-col gap-4">
  <ProfileHeader
    name={data.name}
    handle={data.profile.handle}
    lastHandle={data.profile.lastHandle}
    did={data.profile.did}
    description={data.profile.description}
    avatar={data.profile.avatar}
    ownPage={data.ownActor === data.profile.did}
    newMember={data.profile.newMember === true}
  >
    {#snippet actions()}
      {#if data.relations !== null && !blocked}
        <RelationActions
          did={data.profile.did}
          name={data.name}
          follow={follow ?? "none"}
          friend={friend.state ?? "none"}
          friendship={friend.friendship}
        />
      {/if}
      {#if message !== null && !blocked && !data.relationsUnread}
        <IconButton href={message} variant="ghost" icon="comment" label="Message {data.name}" />
      {/if}
      {#if data.relations !== null}
        <SafetyMenu
          did={data.profile.did}
          name={data.name}
          {blocked}
          muted={data.relations.muted}
          reportError={form && "error" in form && form.kind === "report" ? form.error : undefined}
          reportRefused={form !== null && "refused" in form && form.refused === true}
        />
      {/if}
      {#if !data.signedIn || data.relationsUnread}
        <IconButton
          href={reportHref(data.profile.did, page.url.pathname)}
          variant="ghost"
          icon="warning"
          label="Report {data.name}"
        />
      {/if}
      {@const bookmark = data.bookmarks?.[data.pageAddress]}
      {#if bookmark !== undefined && !blocked && !data.relationsUnread}
        <BookmarkButton subject={data.pageAddress} {bookmark} name={data.name} />
      {/if}
      <!-- The page alone: this visit's address can hold the viewer's bookmark key and a card shared with few. -->
      <ShareButton url="{page.url.origin}{page.url.pathname}" name={data.name} />
    {/snippet}
  </ProfileHeader>
  {#if blocked}
    <p class="text-muted-foreground text-sm">
      You blocked {data.name}. They can't see your pages for followers, friends or close friends.
    </p>
  {:else if data.relations?.muted}
    <Badge variant="secondary" class="self-start">Muted</Badge>
  {/if}
  {#if !data.signedIn}
    <p class="text-sm text-muted-foreground">
      unset is where people keep their own page and message each other privately.
      <a class="underline underline-offset-4" href="{resolve('/login')}?next={encodeURIComponent(page.url.pathname)}"
        >Sign in to follow {data.name}</a
      >.
    </p>
  {/if}
  <p role="status" class={["text-sm", failed && "text-destructive"]}>{status}</p>
  {#if data.openedUnread}
    <p role="status" class="text-sm">{messageOf("bookmarks.unavailable")}</p>
  {:else if data.openedGone}
    <p role="status" class="text-sm">
      What you bookmarked isn't available. It may have been deleted, moved or shared with fewer people since.
    </p>
  {/if}
  {#if data.own && data.leftOut > 0}
    <p class="text-sm">
      {data.leftOut === 1 ? "1 card isn't" : `${data.leftOut} cards aren't`} shown here: what your page lists is missing or
      can't be read. Another app may have changed or deleted it. Only you see this.
    </p>
  {/if}
  {#if data.relationsUnread}
    {@const title = `We couldn't check whether you follow or blocked ${data.name}, so their cards aren't shown.`}
    {#if data.relationsProblem}
      <p role="status" class="text-sm">{title} {data.relationsProblem}</p>
    {:else}
      <LoadProblem {title} class="max-w-md" />
    {/if}
  {:else if blocked}
    <!-- Nothing more of a blocked member is shown. -->
  {:else if data.unpublished}
    <section role="status" class="bg-card max-w-md rounded-lg border p-5">
      <h2 class="mb-2 text-lg font-medium">This page is private for now</h2>
      <p class="text-sm">
        {#if data.own}
          Only you can see it. <a class="underline" href={resolve("/(app)/settings/privacy")}
            >Choose who sees your page</a
          > to publish it.
        {:else}
          {data.name} hasn't published their page yet.
        {/if}
      </p>
    </section>
  {:else if data.restricted}
    <section role="status" class="bg-card max-w-md rounded-lg border p-5">
      <h2 class="mb-2 text-lg font-medium">This page is shared privately</h2>
      <p class="text-sm">
        {#if data.relations?.follow === "pending" || data.relations?.friend === "pending"}
          Your request is waiting for {data.name} to approve it. Their page shows here once they do.
        {:else if data.relations?.follow === "accepted" || data.relations?.friend === "accepted"}
          {data.name} shares this page with a smaller group than the one you are in.
        {:else if data.signedIn}
          {data.name} keeps this page for some people only. If they share it with followers, following them shows it.
        {:else}
          {data.name} keeps this page for some people only. Signing in may show more.
        {/if}
      </p>
    </section>
  {:else if placed.length === 0}
    <section class="bg-card max-w-md rounded-lg border p-5" aria-labelledby="no-cards-title">
      {#if data.own}
        <h2 id="no-cards-title" class="mb-2 text-lg font-medium">Your page has no cards yet</h2>
        <p class="mb-4 text-sm text-muted-foreground">
          Cards hold what you want people to find: a few words about you, links, pictures, ways to reach you.
        </p>
        <Button href={resolve("/(app)/me/@[actor=actor]", { actor: profilePath(data.profile).slice(2) })}
          >Add your first card</Button
        >
      {:else}
        <h2 id="no-cards-title" class="mb-2 text-lg font-medium">Nothing here yet</h2>
        <p class="text-sm text-muted-foreground">{data.name} has nothing to show you here yet.</p>
      {/if}
    </section>
  {/if}
  <CardBoard {placed} {rulesOf} keyOf={(_: unknown, index: number) => index}>
    {#snippet cell({ item, position, count, place }: Shown<PublicCard>)}
      <ProfileCard
        card={item}
        label="{cardName(item.kind)}, {position + 1} of {count}"
        size={place}
        owner={data.profile.did}
      />
      {@const subject = cardSubject(data.profile.did, item)}
      {@const bookmark = subject === undefined ? undefined : data.bookmarks?.[subject]}
      {#if subject !== undefined}<span id={cardAnchor(subject)} class="absolute -top-20" aria-hidden="true"></span>{/if}
      {#if !data.own}
        <CardReportMenu
          items={reportItems(item, data.profile.did)}
          name="{cardName(item.kind)} {position + 1} of {count}"
          class="bg-background absolute -end-2 -bottom-2 overflow-hidden rounded-full border shadow-sm"
        />
      {/if}
      {#if subject !== undefined && bookmark !== undefined}
        <BookmarkButton
          {subject}
          {bookmark}
          name="{cardName(item.kind)} {position + 1} of {count}"
          class="bg-background absolute -end-2 -top-2 overflow-hidden rounded-full border shadow-sm"
        />
      {/if}
    {/snippet}
  </CardBoard>
</div>
<p id={NEW_TAB_NOTE} class="sr-only">Opens in a new tab.</p>
