<script lang="ts">
  // Settings › Devices: the browsers the member is signed in on, newest first, and signing one out.
  // This browser signs out with the usual Sign out, which also ends the AT Protocol grant with the last session. Plain
  // forms, so the page works with no script.
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();

  const error = $derived(form?.error ?? data.error);
  const signInAgain = $derived(form?.signInAgain ?? data.signInAgain);
  const day = (iso: string) => new Date(iso).toLocaleDateString("en", { dateStyle: "medium", timeZone: "UTC" });
  const row = "flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between";
</script>

<svelte:head><title>Devices · Unset</title></svelte:head>

<Card.Root class="w-full" role="region" aria-labelledby="devices-title">
  <Card.Header>
    <Card.Title><h1 id="devices-title">Devices</h1></Card.Title>
    <Card.Description>
      The browsers you're signed in on. If you don't recognise one, or no longer use it, sign it out. To sign out this
      browser, use Sign out.
    </Card.Description>
  </Card.Header>
  <Card.Content>
    {#if data.devices !== null}
      <ul class="m-0 list-none divide-y p-0">
        {#each data.devices as device (device.id)}
          <li class={row}>
            <div class="flex items-start gap-3">
              <Icon name="devices" size={24} class="mt-0.5 shrink-0 text-muted-foreground" />
              <div class="flex flex-col gap-1">
                <span class="flex flex-wrap items-baseline gap-x-2">
                  <span class="font-medium">{device.label}</span>
                  {#if device.current}<span class="text-sm text-muted-foreground">This browser</span>{/if}
                </span>
                <span class="text-sm text-muted-foreground">
                  Signed in <time datetime={device.createdAt}>{day(device.createdAt)}</time> · Last active
                  <time datetime={device.lastActiveAt}>{day(device.lastActiveAt)}</time>
                </span>
              </div>
            </div>
            {#if device.current}
              <form method="POST" action="/logout">
                <Button type="submit" variant="outline"><Icon name="signout" size={16} />Sign out</Button>
              </form>
            {:else}
              <form method="POST" action="?/end">
                <input type="hidden" name="id" value={device.id} />
                <Button type="submit" variant="outline">
                  <Icon name="signout" size={16} />Sign out<span class="sr-only"> {device.label}</span>
                </Button>
              </form>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
    {#if error !== null}<Alert.Root variant="destructive" class="mt-4"
        ><Alert.Description>{error}</Alert.Description></Alert.Root
      >{/if}
    {#if signInAgain}
      <form method="POST" action="/logout" class="mt-2">
        <Button type="submit" variant="outline"><Icon name="signout" size={16} />Sign out to sign in again</Button>
      </form>
    {/if}
    {#if form?.ended}<p role="status" class="mt-4">That browser is signed out.</p>{/if}
  </Card.Content>
</Card.Root>
