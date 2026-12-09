<script lang="ts">
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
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
</script>

<svelte:head><title>{name} · Unset</title></svelte:head>

<div class="mx-auto flex w-full max-w-2xl flex-col gap-4">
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
