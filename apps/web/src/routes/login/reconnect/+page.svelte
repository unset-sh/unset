<script lang="ts">
  // Works without script: one button, then the member's own server asks for their password.
  import { resolve } from "$app/paths";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import { pending } from "#lib/components/pending.ts";
  import Wordmark from "#lib/components/wordmark.svelte";
  import { asOpened } from "#lib/shell/opened-for.ts";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const next = $derived(form?.next ?? data.next);
</script>

<svelte:head><title>Reconnect your account · unset</title></svelte:head>

<main class="mx-auto flex min-h-svh w-full max-w-md flex-col justify-center gap-4 px-4">
  <Wordmark class="self-center" />
  <Card.Root class="w-full" role="region" aria-labelledby="reconnect-title">
    <Card.Header>
      <Card.Title><h1 id="reconnect-title">Reconnect your account</h1></Card.Title>
      <Card.Description>
        You are still signed in to unset, but unset is no longer connected to your account's server, where your page and
        your pictures are kept. Reconnect to go on.
      </Card.Description>
    </Card.Header>
    {#if form?.error}
      <Card.Content>
        <Alert.Root variant="destructive" role="alert"><Alert.Description>{form.error}</Alert.Description></Alert.Root>
      </Card.Content>
    {/if}
    <Card.Footer class="flex gap-3">
      <form {@attach pending} method="POST" autocomplete="off" action={asOpened("/login/reconnect")}>
        {#if next !== null}<input type="hidden" name="next" value={next} />{/if}
        <Button type="submit">Reconnect</Button>
      </form>
      <form {@attach pending} method="POST" autocomplete="off" action={asOpened("/logout")}>
        <Button type="submit" variant="outline">Sign out</Button>
      </form>
    </Card.Footer>
    <p class="px-6 pb-6 text-sm text-muted-foreground">
      Did you end unset's access yourself? That does not sign out your other browsers. To do that, go to
      <a class="underline" href={resolve("/(app)/settings/security")}>Settings › Security</a> and choose “Sign out everywhere
      else”.
    </p>
  </Card.Root>
</main>
