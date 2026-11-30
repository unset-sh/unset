<script lang="ts">
  // Settings › Account (ported from the old app's account-settings.svelte, Undefined6799/unset@0bb11e9): who the
  // member is, where their password lives, signing out, and (coming soon) deleting their unset.sh account; deleting
  // the AT Protocol account itself is the sign-in server's (Alex, 2026-11-26). The old app's "sign out everywhere" is
  // dropped (Alex, 2026-11-26). Sign out is a plain form that posts with no script.
  import { Icon } from "#lib/components/icon/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  const row = "grid gap-1 py-3 first:pt-0 last:pb-0 sm:grid-cols-[7rem_minmax(0,1fr)] sm:gap-4";
  const term = "font-mono text-xs leading-6 tracking-wider text-muted-foreground uppercase";
  const action =
    "flex flex-col items-start gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-6";
</script>

<svelte:head><title>Account · Unset</title></svelte:head>

<h1 class="sr-only">Account</h1>
<Card.Root>
  <Card.Header><Card.Title><h2>Your account</h2></Card.Title></Card.Header>
  <Card.Content>
    {#if data.account !== null}
      <dl class="m-0 divide-y">
        <div class={row}>
          <dt class={term}>Handle</dt>
          <dd class="m-0 min-w-0">
            {#if data.account.handle !== null}
              <code class="font-mono text-sm [overflow-wrap:anywhere]">@{data.account.handle}</code>
            {:else}
              <span class="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
                <Icon name="warning" size={16} />Your handle could not be confirmed just now.
              </span>
            {/if}
          </dd>
        </div>
        <div class={row}>
          <dt class={term}>DID</dt>
          <dd class="m-0 min-w-0"><code class="font-mono text-sm break-all">{data.account.did}</code></dd>
        </div>
      </dl>
    {:else}
      <p role="alert">{data.error}</p>
    {/if}
  </Card.Content>
</Card.Root>

<Card.Root>
  <Card.Header>
    <Card.Title><h2>Password and email</h2></Card.Title>
    <Card.Description>
      Your password and email are on your sign-in server, which also holds your whole AT Protocol account. Deleting that
      account there deletes it for every app you use with it.
    </Card.Description>
  </Card.Header>
  <Card.Content>
    <Button variant="outline" disabled><Icon name="external" size={16} />Your sign-in server, coming soon</Button>
  </Card.Content>
</Card.Root>

<Card.Root>
  <Card.Header><Card.Title><h2>Sign out</h2></Card.Title></Card.Header>
  <Card.Content>
    <form method="POST" action="/logout" class={action}>
      <p class="m-0 text-sm text-muted-foreground">Signs this browser out of unset.sh.</p>
      <Button type="submit" variant="outline" class="shrink-0"><Icon name="signout" size={16} />Sign out</Button>
    </form>
  </Card.Content>
</Card.Root>

<Card.Root>
  <Card.Header>
    <Card.Title><h2>Delete your unset.sh account</h2></Card.Title>
    <Card.Description>
      Removes what unset.sh keeps about you and ends its access to your AT Protocol account. Your AT Protocol account
      and its records stay on your sign-in server. Coming soon.
    </Card.Description>
  </Card.Header>
  <Card.Content>
    <Button variant="destructive" disabled><Icon name="delete" size={16} />Delete unset.sh account</Button>
  </Card.Content>
</Card.Root>
