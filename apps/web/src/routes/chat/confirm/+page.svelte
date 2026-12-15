<!--
  What stands between the member and chat, shown in the tab or inside the shell's chat box frame (`dock`): the passkey
  step, a passkey to add first, a session that ended, or chat being closed or down. Inside the frame nothing may
  navigate the top page (the frame is sandboxed without it), so links that leave chat open a new tab there.
-->
<script lang="ts">
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import { onMount } from "svelte";
  import { messageOf } from "#lib/errors/index.ts";
  import ConfirmDialog from "#lib/components/confirm/confirm-dialog.svelte";
  import { resolve } from "$app/paths";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  // onMount runs only in the browser, so the button waits for the script that its passkey step needs.
  let ready = $state(false);
  onMount(() => (ready = true));
  let busy = $state(false);
  let confirmDialog = $state<ReturnType<typeof ConfirmDialog>>();
  let problem = $state<string | null>(null);

  async function confirm() {
    busy = true;
    problem = (await confirmDialog?.ask()) ?? null;
    // A full navigation, so the hop's redirect, and the ticket in it, never pass through this page's script.
    if (problem === null) location.replace(data.hop);
    else busy = false;
  }

  const away = $derived(data.dock ? { target: "_blank", rel: "noopener noreferrer" } : {});
</script>

<svelte:head><title>Open Messages · unset</title></svelte:head>

<ConfirmDialog bind:this={confirmDialog} methods={data.confirm} chatReset={data.chatReset} />

<main class="mx-auto flex min-h-svh w-full max-w-md items-center p-4">
  <Card.Root class="w-full">
    {#if data.code === "security.passkey_required"}
      <Card.Header>
        <Card.Title><h1>Confirm it's you</h1></Card.Title>
        <Card.Description>
          {#if data.chatReset === null}
            Messages opens on a new browser only after you confirm it's you. This keeps your messages locked to you,
            even if someone else gets into your unset account.
          {:else if data.forceReset}
            Resetting your messages key gives you a new recovery key. Your old messages stay locked until you enter your
            old recovery key. Confirm it's you first.
          {:else}
            Starting your messages setup again replaces its unfinished signing keys. Confirm it's you first, so no one
            else can do this for you.
          {/if}
        </Card.Description>
      </Card.Header>
      <Card.Footer class="flex flex-col items-start gap-3">
        <Button onclick={confirm} disabled={busy || !ready}><Icon name="private" size={16} />Confirm it's you</Button>
        {#if !data.dock}<Button href={resolve("/(app)/home")} variant="ghost">Back to unset</Button>{/if}
        <!-- Always on the page, so a change of its text is read out. -->
        <p role="status" class="m-0 text-sm">{problem ?? ""}</p>
        <noscript><p class="m-0 text-sm text-muted-foreground">Confirming needs JavaScript.</p></noscript>
      </Card.Footer>
    {:else if data.code === "security.passkey_missing"}
      <Card.Header>
        <Card.Title><h1>Add a way to confirm first</h1></Card.Title>
        <Card.Description>
          Messages asks you to confirm it's you each time it opens on a new browser. Add a passkey, an authenticator app
          or an email for codes, then open Messages again.
        </Card.Description>
      </Card.Header>
      <Card.Footer class="flex flex-col items-start gap-3">
        <Button href={resolve("/(app)/settings/security")} {...away}
          ><Icon name="add" size={16} />Add a way to confirm</Button
        >
        <Button href={data.hop} variant="outline" data-sveltekit-reload>I've added one, open Messages</Button>
        {#if !data.dock}<Button href={resolve("/(app)/home")} variant="ghost">Back to unset</Button>{/if}
      </Card.Footer>
    {:else if data.code === "login.session_ended"}
      <Card.Header>
        <Card.Title><h1>Sign in again</h1></Card.Title>
        <Card.Description>
          {data.dock
            ? "Your unset session has ended. Reload this page to sign in again, then open Messages."
            : "Your unset session has ended. Sign in again, then open Messages."}
        </Card.Description>
      </Card.Header>
      {#if !data.dock}
        <Card.Footer><Button href={resolve("/login")}><Icon name="profile" size={16} />Sign in</Button></Card.Footer>
      {/if}
    {:else}
      <Card.Header>
        <Card.Title><h1>Messages can't open right now</h1></Card.Title>
      </Card.Header>
      <Card.Content>
        <Alert.Root><Alert.Description>{messageOf(data.code)}</Alert.Description></Alert.Root>
      </Card.Content>
      <Card.Footer class="flex flex-col items-start gap-3">
        {#if data.code !== "chat.closed"}
          <Button href={data.hop} variant="outline" data-sveltekit-reload>Try again</Button>
        {/if}
        {#if !data.dock}<Button href={resolve("/(app)/home")} variant="ghost">Back to unset</Button>{/if}
      </Card.Footer>
    {/if}
  </Card.Root>
</main>
