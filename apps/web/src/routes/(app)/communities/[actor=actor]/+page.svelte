<script lang="ts">
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { CARD_TYPES } from "@unset-sh/card-grid";
  import type { PublicCard } from "#lib/card-board/cards.ts";
  import { arrange, type Shown } from "#lib/card-board/layout.ts";
  import CardBoard from "#lib/components/profile/card-board.svelte";
  import ProfileCard from "#lib/components/profile/cards/profile-card.svelte";
  import { NEW_TAB_NOTE } from "#lib/components/profile/cards/bodies.ts";
  import { cardName } from "#lib/components/profile/cards/registry.ts";
  import { pending } from "#lib/components/pending.ts";
  import ShareButton from "#lib/components/profile/share-button.svelte";
  import BookmarkButton from "#lib/components/bookmarks/bookmark-button.svelte";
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
    return standing?.status === "member" ? `You joined ${name}.` : "Your request to join was sent.";
  });
  const bookmark = $derived(form && "bookmarked" in form ? form.bookmarked : data.bookmark);
  const count = (n: number) => (n === 1 ? "1 member" : `${n} members`);
  const rulesOf = (card: PublicCard) => CARD_TYPES[card.kind];
  const placed = $derived(arrange(data.cards ?? [], (card) => card.layout ?? null, rulesOf));
  const tabs = $derived([
    { tab: "public", label: "Public", href: page.url.pathname },
    { tab: "members", label: "Members", href: `${page.url.pathname}?tab=members` },
  ] as const);
</script>

<svelte:head><title>{name} · Unset</title></svelte:head>

<div class="flex flex-col gap-4">
  <Card.Root role="region" aria-labelledby="community-title">
    <Card.Header>
      <Badge variant="outline" class="w-fit">Community</Badge>
      <Card.Title><h1 id="community-title">{name}</h1></Card.Title>
      <Card.Description>
        @{data.community.handle}{#if standing?.memberCount !== undefined}
          · {count(standing.memberCount)}{/if}
      </Card.Description>
    </Card.Header>
    <Card.Content class="flex flex-col gap-4">
      {#if data.community.about === undefined}
        <p class="text-muted-foreground">Only this community's members can see what it is about.</p>
      {:else if data.community.about.description}
        <p class="whitespace-pre-line">{data.community.about.description}</p>
      {/if}
      <p role="status" class="text-sm">{said}</p>
      {#if form && "error" in form}
        <Alert.Root variant="destructive" role="alert"><Alert.Description>{form.error}</Alert.Description></Alert.Root>
      {:else if data.problem !== null}
        <Alert.Root role="alert"><Alert.Description>{data.problem}</Alert.Description></Alert.Root>
      {/if}
    </Card.Content>
    <Card.Footer class="flex flex-wrap items-center gap-3">
      {#if !data.shell.signedIn}
        <Button href="{resolve('/login')}?next={encodeURIComponent(page.url.pathname)}">Sign in to join</Button>
      {:else if standing?.status === "member"}
        <Badge variant="secondary">You're a member</Badge>
        <form {@attach pending} method="POST" action="?/leave">
          <Button type="submit" variant="outline">Leave community</Button>
        </form>
      {:else if standing?.status === "pending"}
        <p class="text-sm">Your request to join is waiting for an admin.</p>
        <form {@attach pending} method="POST" action="?/leave">
          <Button type="submit" variant="outline">Withdraw request</Button>
        </form>
      {:else if standing?.joinPolicy === "invite"}
        <p class="text-sm text-muted-foreground">This community takes new members by invitation only.</p>
      {:else if standing !== null}
        <form {@attach pending} method="POST" action="?/join">
          <Button type="submit">{standing.joinPolicy === "approval" ? "Ask to join" : "Join community"}</Button>
        </form>
      {/if}
      {#if bookmark !== null}
        <span class="ms-auto"><BookmarkButton subject={pageSubject(data.community.did)} saved={bookmark} {name} /></span
        >
      {/if}
    </Card.Footer>
  </Card.Root>

  <section aria-labelledby="tabs-title" class="flex flex-col gap-3">
    <h2 id="tabs-title" class="sr-only">Pages</h2>
    <nav aria-label="Community pages" class="flex gap-2">
      {#each tabs as each (each.tab)}
        <Button
          href={each.href}
          variant={data.tab === each.tab ? "secondary" : "ghost"}
          aria-current={data.tab === each.tab ? "page" : undefined}>{each.label}</Button
        >
      {/each}
    </nav>
    {#if data.tabProblem !== null}
      <Alert.Root role="alert"><Alert.Description>{data.tabProblem}</Alert.Description></Alert.Root>
    {:else if data.cards === null}
      <p class="text-muted-foreground">Only members of {name} can see this page.</p>
    {:else if data.cards.length === 0}
      <p class="text-muted-foreground">
        {data.tab === "public" ? "Nothing here yet." : "Nothing for members here yet."}
      </p>
    {:else}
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
    {/if}
  </section>

  {#if standing?.status === "member"}
    <Card.Root role="region" aria-labelledby="invite-title">
      <Card.Header>
        <Card.Title><h2 id="invite-title">Invite people</h2></Card.Title>
        <Card.Description>
          {standing.joinPolicy === "open"
            ? "Anyone with this link can join."
            : "Anyone with this link can ask to join."}
        </Card.Description>
      </Card.Header>
      <Card.Content class="flex items-center gap-2">
        <label for="invite-link" class="sr-only">Invite link</label>
        <Input id="invite-link" readonly value={page.url.href} class="font-mono text-sm" />
        <ShareButton url={page.url.href} {name} />
      </Card.Content>
    </Card.Root>

    {#if data.members !== null}
      <Card.Root role="region" aria-labelledby="members-title">
        <Card.Header><Card.Title><h2 id="members-title">Members</h2></Card.Title></Card.Header>
        <Card.Content>
          <ul class="flex flex-col gap-2">
            {#each data.members as member (member.did)}
              <li class="flex items-center justify-between gap-3">
                <a
                  class="truncate underline"
                  href={resolve("/(app)/@[actor=actor]", { actor: member.handle ?? member.did })}
                  >@{member.handle ?? member.did}</a
                >
                {#if member.roles.includes("admin")}<Badge variant="outline">Admin</Badge>{/if}
              </li>
            {/each}
          </ul>
        </Card.Content>
      </Card.Root>
    {/if}
  {/if}
</div>
<p id={NEW_TAB_NOTE} class="sr-only">Opens in a new tab.</p>
