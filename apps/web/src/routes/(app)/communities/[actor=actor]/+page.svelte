<script lang="ts">
  import { asOpened } from "#lib/shell/opened-for.ts";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { CARD_TYPES } from "@unset-sh/card-grid";
  import type { PublicCard } from "#lib/card-board/cards.ts";
  import { arrange, type Shown } from "#lib/card-board/layout.ts";
  import CardBoard from "#lib/components/cards/card-board.svelte";
  import PicturesSignIn from "#lib/image-library/pictures-sign-in.svelte";
  import PageEditor from "#lib/page-editor/page-editor.svelte";
  import { communityTarget } from "#lib/page-editor/target.ts";
  import ProfileCard from "#lib/components/cards/profile-card.svelte";
  import { NEW_TAB_NOTE } from "#lib/components/cards/bodies.ts";
  import { cardName } from "#lib/components/cards/registry.ts";
  import { pending } from "#lib/components/pending.ts";
  import { actorName, profileName } from "#lib/profile/path.ts";
  import ProfileHeader from "#lib/profile/profile-header.svelte";
  import ShareButton from "#lib/profile/share-button.svelte";
  import IconButton from "#lib/components/icon-button.svelte";
  import LoadProblem from "#lib/components/load-problem/load-problem.svelte";
  import SignInAgain from "#lib/components/sign-in-again/sign-in-again.svelte";
  import BookmarkButton from "#lib/bookmarks/bookmark-button.svelte";
  import { pageSubject } from "#lib/bookmarks/subject.ts";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Badge } from "@unset-sh/ui/components/ui/badge/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const name = $derived(data.community.about?.displayName ?? data.community.handle);
  const standing = $derived(data.standing);
  const said = $derived.by(() => {
    if (!form || !("changed" in form)) return "";
    if (form.changed === "leave") return standing?.status === "none" ? `You left ${name}.` : "";
    if (form.changed === "withdraw") return standing?.status === "none" ? "Your request was withdrawn." : "";
    return standing?.status === "member" ? `You joined ${name}.` : "Your request to join was sent.";
  });
  const count = (n: number) => (n === 1 ? "1 member" : `${n} members`);
  const rulesOf = (card: PublicCard) => CARD_TYPES[card.kind];
  const placed = $derived(arrange(data.cards ?? [], (card) => card.layout ?? null, rulesOf));
  const tabs = $derived([
    { tab: "public", label: "Public", href: page.url.pathname },
    { tab: "members", label: "Members", href: `${page.url.pathname}?tab=members` },
    ...(standing?.tabs.includes("admins") === true
      ? [{ tab: "admins", label: "Admins", href: `${page.url.pathname}?tab=admins` } as const]
      : []),
    ...(standing?.status === "member" || data.tab === "activity"
      ? [{ tab: "activity", label: "Activity", href: `${page.url.pathname}?tab=activity` } as const]
      : []),
  ]);
  const cardTab = $derived(data.tab === "activity" ? "public" : data.tab);
  const when = (at: string) =>
    new Date(at).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  const here = $derived(tabs.find((each) => each.tab === data.tab)?.href ?? page.url.pathname);
  /** Keeps the tab across a form post or edit, so a no-JS answer lands where it was asked. */
  const withQuery = (key: string) => `${here}${here.includes("?") ? "&" : "?"}${key}`;
  /** A form's action, naming the community this page shows: the action takes it for no other. */
  const ofCommunity = (action: string) => withQuery(`community=${data.community.did}&${action}`);
  const editHref = $derived(withQuery("edit"));
  /** Every save names its tab, the Public one too, and the community: the action takes neither for another. */
  const saveAction = $derived(`${page.url.pathname}?tab=${cardTab}&edit&community=${data.community.did}&/save`);
  /** The tab's cards as this editing visit last read them: a reload that fails while it goes on keeps the drafts. */
  let lastRead: { where: string; cards: NonNullable<typeof data.editing> } | null = null;
  const where = $derived(`${data.community.did} ${data.tab}`);
  const editing = $derived.by(() => {
    if (data.editing !== null) lastRead = { where, cards: data.editing };
    else if (!page.url.searchParams.has("edit")) lastRead = null;
    return data.editing ?? (!data.editsOther && lastRead?.where === where ? lastRead.cards : null);
  });
  /** The page's own address, without the tab, an edit or a form action a visit happened to carry. */
  const link = $derived(`${page.url.origin}${page.url.pathname}`);
  /** Admins edit; the group host decides for certain when they save. */
  const admin = $derived(standing?.tabs.includes("admins") === true);
  const allMembers = $derived(data.membersNext === null && !data.membersEarlier);
  /** The host refuses to let a group's last admin go; say so rather than offer it, when everyone in it is listed. */
  const onlyAdmin = $derived(
    admin && allMembers && data.members?.filter((each) => each.roles.includes("admin")).length === 1,
  );
  const answered = $derived(
    form && "answered" in form ? (form.answered === "admitted" ? "They're in." : "Request declined.") : "",
  );
  const requests = $derived(standing?.admits === true ? (standing.requests ?? []) : []);
</script>

<svelte:head><title>{name} · unset</title></svelte:head>

<div class="flex flex-col gap-4">
  <ProfileHeader
    {name}
    handle={data.community.handle}
    did={data.community.did}
    {...data.community.about?.avatar === undefined ? {} : { avatar: data.community.about.avatar }}
    description={data.community.about === undefined
      ? "Only this community's members can see what it is about."
      : data.community.about.description}
  >
    {#snippet actions()}
      {#if data.shell.signedIn && standing?.status === "member"}
        <Badge variant="secondary">Member</Badge>
      {:else if data.shell.signedIn && standing?.status === "pending"}
        <form {@attach pending} method="POST" autocomplete="off" action={asOpened(ofCommunity("/withdraw"))}>
          <Button type="submit" size="sm" variant="outline">Withdraw request</Button>
        </form>
      {:else if data.shell.signedIn && standing?.joinPolicy === "approval"}
        <Button href={resolve("/(app)/communities/[actor=actor]/join", { actor: data.community.handle })} size="sm"
          >Ask to join</Button
        >
      {:else if data.shell.signedIn && standing?.joinPolicy === "open"}
        <form {@attach pending} method="POST" autocomplete="off" action={asOpened(ofCommunity("/join"))}>
          <Button type="submit" size="sm">Join</Button>
        </form>
      {/if}
      {#if editing !== null}
        <IconButton href={here} variant="secondary" icon="edit" label="Stop editing" />
      {:else if admin && data.tab !== "activity"}
        <IconButton href={editHref} variant="ghost" icon="edit" label="Edit page" />
      {/if}
      {#if admin}
        <IconButton
          href={resolve("/(app)/communities/[actor=actor]/settings", { actor: data.community.handle })}
          variant="ghost"
          icon="settings"
          label="Community settings"
        />
      {/if}
      {#if standing?.status === "member"}
        <IconButton
          href="{resolve('/(app)/settings/notifications')}?at=community:{data.community.did}#community-{data.community
            .did}"
          variant="ghost"
          icon="notifications"
          label="Notifications from {name}"
        />
      {/if}
      {#if data.bookmark !== null}
        <BookmarkButton subject={pageSubject(data.community.did)} bookmark={data.bookmark} {name} />
      {/if}
      <ShareButton url={link} {name} />
    {/snippet}
  </ProfileHeader>
  {#if standing?.memberCount !== undefined}
    <p class="text-sm text-muted-foreground">{count(standing.memberCount)}</p>
  {/if}
  {#if !data.shell.signedIn}
    <p class="text-sm text-muted-foreground">
      <a data-role="text-link" href="{resolve('/login')}?next={encodeURIComponent(here)}">Sign in to join {name}</a>.
    </p>
  {:else if standing?.status === "pending"}
    <p class="text-sm text-muted-foreground">Your request to join is waiting for an admin.</p>
  {:else if standing?.joinPolicy === "invite" && standing.status === "none"}
    <p class="text-sm text-muted-foreground">This community takes new members by invitation only.</p>
  {:else if standing?.status === "none" && standing.joinPolicy === undefined}
    <p class="text-sm text-muted-foreground">
      unset can't tell how this community takes new members, so you can't join it here right now.
    </p>
  {/if}
  <p role="status" class="text-sm">{said}</p>
  {#if form && "error" in form && !("save" in form)}
    <Alert.Root variant="destructive" role="alert"><Alert.Description>{form.error}</Alert.Description></Alert.Root>
  {:else if data.problem !== null}
    <Alert.Root role="alert"><Alert.Description>{data.problem}</Alert.Description></Alert.Root>
  {/if}

  <section aria-labelledby="tabs-title" class="flex flex-col gap-3">
    <h2 id="tabs-title" class="sr-only">Pages</h2>
    <div class="flex flex-wrap items-center justify-between gap-2">
      <nav aria-label="Community pages" class="flex gap-2">
        {#each tabs as each (each.tab)}
          <Button
            href={each.href}
            variant={data.tab === each.tab ? "secondary" : "ghost"}
            aria-current={data.tab === each.tab ? "page" : undefined}>{each.label}</Button
          >
        {/each}
      </nav>
    </div>
    {#if data.editProblem !== null && editing === null && !data.signInAgain}
      <LoadProblem title="This page's cards couldn't be loaded for editing" />
    {/if}
    {#if data.tab === "activity"}
      {#if data.activityProblem}
        <LoadProblem title="This community's activity couldn't be loaded" />
      {:else if data.activity === null}
        <p class="text-muted-foreground">Only members of {name} can see its activity.</p>
      {:else if data.activity.entries.length === 0}
        <p class="text-muted-foreground">Nothing has happened here yet.</p>
      {:else}
        <ol class="m-0 flex list-none flex-col gap-3 p-0">
          {#each data.activity.entries as entry (`${entry.kind} ${entry.did} ${entry.at}`)}
            <li class="flex flex-col gap-1 border-b pb-3 last:border-b-0">
              <span>
                <a class="underline" href={resolve("/(app)/@[actor=actor]", { actor: entry.did })}>{actorName(entry)}</a
                >
                {entry.kind === "joined" ? "joined" : "asked to join"}
                <span class="text-sm text-muted-foreground">· <time datetime={entry.at}>{when(entry.at)}</time></span>
              </span>
              {#if entry.message !== undefined}
                <span class="text-sm whitespace-pre-line text-muted-foreground">{entry.message}</span>
              {/if}
            </li>
          {/each}
        </ol>
        {#if data.activity.cursor !== null}
          <Button
            href="{page.url.pathname}?tab=activity&cursor={encodeURIComponent(data.activity.cursor)}"
            variant="outline"
            size="sm"
            class="self-start">Older</Button
          >
        {/if}
        {#if data.activity.limited}
          <p class="text-sm text-muted-foreground">Some older activity may not be shown.</p>
        {/if}
      {/if}
    {:else if editing !== null}
      <noscript><p class="text-sm">Editing this page needs JavaScript. Turn it on to change these cards.</p></noscript>
      <!-- One editor for one tab of one community: another's never opens with these cards' unsaved words. -->
      {#key where}
        <PicturesSignIn signedIn={data.shell.signedIn}>
          <PageEditor
            data={{ cards: editing, asPublic: false, profile: data.community, pageLevel: cardTab }}
            form={form !== null && "save" in form ? form : null}
            target={communityTarget(data.community.did, data.self, saveAction, data.community.handle, cardTab)}
          >
            {#snippet header()}
              <p class="text-sm text-muted-foreground">
                {data.tab === "public"
                  ? "Anyone can see these cards."
                  : data.tab === "admins"
                    ? "Only admins can see these cards."
                    : "Only members can see these cards."}
              </p>
            {/snippet}
            {#snippet publicLink()}
              <a
                href="{resolve('/(app)/communities/[actor=actor]', {
                  actor: data.community.handle,
                })}{data.tab === 'public' ? '' : `?tab=${data.tab}`}">{page.url.host}{here}</a
              >
            {/snippet}
          </PageEditor>
        </PicturesSignIn>
      {/key}
    {:else if data.signInAgain}
      <Alert.Root>
        <Alert.Title>Sign in again to see this page</Alert.Title>
        <Alert.Description>
          <p>unset now asks your account to show this page's pictures. Sign in again to see it. Nothing was changed.</p>
          <div class="mt-2"><SignInAgain /></div>
        </Alert.Description>
      </Alert.Root>
    {:else if data.tabProblem !== null}
      <LoadProblem title="This page's cards couldn't be loaded" />
    {:else if data.cards === null}
      <p class="text-muted-foreground">Only members of {name} can see this page.</p>
    {:else if data.cards.length === 0}
      <p class="text-muted-foreground">
        {data.tab === "public"
          ? "Nothing here yet."
          : data.tab === "admins"
            ? "Nothing for admins here yet."
            : "Nothing for members here yet."}
      </p>
    {:else}
      <!-- A tab at a time: what one tab's pictures said is not said of another's. -->
      {#key where}
        <PicturesSignIn signedIn={data.shell.signedIn}>
          <CardBoard {placed} {rulesOf} keyOf={(_: unknown, index: number) => index}>
            {#snippet cell({ item, position, count: total, place }: Shown<PublicCard>)}
              <ProfileCard
                card={item}
                label="{cardName(item.kind)}, {position + 1} of {total}"
                size={place}
                owner={data.community.did}
              />
            {/snippet}
          </CardBoard>
        </PicturesSignIn>
      {/key}
    {/if}
  </section>

  {#if standing?.admits === true && (requests.length > 0 || answered !== "")}
    <Card.Root role="region" aria-labelledby="requests-title">
      <Card.Header>
        <Card.Title><h2 id="requests-title">Asking to join</h2></Card.Title>
        <Card.Description>People waiting for an admin to let them in.</Card.Description>
      </Card.Header>
      <Card.Content class="flex flex-col gap-2">
        <p role="status" class="text-sm">{answered}</p>
        {#if requests.length === 0}
          <p class="text-muted-foreground">Nobody else is waiting.</p>
        {:else}
          <ul class="flex flex-col gap-2">
            {#each requests as request (request.did)}
              {@const who = actorName(request)}
              <li class="flex flex-wrap items-center justify-between gap-3">
                <span class="flex min-w-0 flex-col gap-1">
                  <a class="truncate underline" href={resolve("/(app)/@[actor=actor]", { actor: request.did })}>{who}</a
                  >
                  {#if request.message !== undefined}
                    <span class="text-sm whitespace-pre-line text-muted-foreground">{request.message}</span>
                  {/if}
                </span>
                <span class="flex gap-2">
                  <form {@attach pending} method="POST" autocomplete="off" action={asOpened(ofCommunity("/admit"))}>
                    <input type="hidden" name="did" value={request.did} />
                    <Button type="submit" size="sm" aria-label="Let {who} in">Let in</Button>
                  </form>
                  <form {@attach pending} method="POST" autocomplete="off" action={asOpened(ofCommunity("/decline"))}>
                    <input type="hidden" name="did" value={request.did} />
                    <Button type="submit" size="sm" variant="outline" aria-label="Decline {who}">Decline</Button>
                  </form>
                </span>
              </li>
            {/each}
          </ul>
          {#if standing.moreRequests}
            <p class="text-sm text-muted-foreground">
              These are the newest {requests.length}. Older ones, if there are any, appear as you answer these.
            </p>
          {/if}
        {/if}
      </Card.Content>
    </Card.Root>
  {/if}

  {#if standing?.status === "member"}
    <Card.Root role="region" aria-labelledby="invite-title">
      <Card.Header>
        <Card.Title><h2 id="invite-title">Invite people</h2></Card.Title>
        <Card.Description>
          {standing.joinPolicy === "open"
            ? "Anyone with this link can join."
            : standing.joinPolicy === "approval"
              ? "Anyone with this link can ask to join."
              : standing.joinPolicy === "invite"
                ? "This link shows people the community. They can join only when invited."
                : "This link shows people the community."}
        </Card.Description>
      </Card.Header>
      <Card.Content class="flex items-center gap-2">
        <label for="invite-link" class="sr-only">Invite link</label>
        <Input id="invite-link" readonly value={link} class="font-mono text-sm" />
        <ShareButton url={link} {name} />
      </Card.Content>
    </Card.Root>

    {#if data.members !== null}
      <Card.Root role="region" aria-labelledby="members-title">
        <Card.Header><Card.Title><h2 id="members-title">Members</h2></Card.Title></Card.Header>
        <Card.Content>
          <ul class="flex flex-col gap-2">
            {#each data.members as member (member.did)}
              <li class="flex items-center justify-between gap-3">
                <a class="truncate underline" href={resolve("/(app)/@[actor=actor]", { actor: member.did })}
                  >{profileName(member)}</a
                >
                {#if member.roles.includes("admin")}<Badge variant="outline">Admin</Badge>{/if}
              </li>
            {/each}
          </ul>
          {#if !allMembers}
            <nav aria-label="Pages of members" class="flex gap-2 pt-4">
              {#if data.membersEarlier}
                <Button href={here} variant="outline" size="sm">First members</Button>
              {/if}
              {#if data.membersNext !== null}
                <Button href={withQuery(`members=${encodeURIComponent(data.membersNext)}`)} variant="outline" size="sm"
                  >More members</Button
                >
              {/if}
            </nav>
          {/if}
        </Card.Content>
      </Card.Root>
    {:else}
      <LoadProblem title="Who is in {name} couldn't be loaded" />
    {/if}
    {#if onlyAdmin}
      <p class="text-sm text-muted-foreground">You're its only admin, so you can't leave yet.</p>
    {:else}
      <form
        {@attach pending}
        method="POST"
        autocomplete="off"
        action={asOpened(ofCommunity("/leave"))}
        class="self-start"
      >
        <Button type="submit" variant="outline" size="sm">Leave {name}</Button>
      </form>
    {/if}
  {/if}
</div>
<p id={NEW_TAB_NOTE} class="sr-only">Opens in a new tab.</p>
