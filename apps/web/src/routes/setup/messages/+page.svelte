<script lang="ts">
  // Setup › Messages: what setting up messages takes, then the chat page. The recovery key is required, the passkey not.
  import SetupPage from "#lib/components/setup/setup-page.svelte";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { resolve } from "$app/paths";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
  // The roadmap shows Messages as done in this state, so this page does not offer the setup again.
  const ready = $derived(data.state === "ready");
</script>

<SetupPage
  eyebrow="Messages"
  step="messages"
  title={ready ? "Messages are set up" : "Set up messages"}
  description={ready
    ? "Your recovery key is saved. Nothing is left to do here."
    : "Your messages are locked so only you can read them. Save your recovery key to finish setting up."}
>
  {#if data.state === "needs_attention"}
    <Alert.Root role="status">
      <Alert.Description>
        Your messages setup stopped before it finished, so messages aren't ready yet. Open Messages to see what's left.
      </Alert.Description>
    </Alert.Root>
  {/if}
  {#if !ready}<ol class="m-0 grid list-none gap-3 p-0">
      <li class="rounded-lg border px-4 py-3">
        <span class="font-medium">1. Save your recovery key</span>
        <span class="block text-sm text-muted-foreground"
          >It opens your messages if you lose your devices. Write it down or save it in a password manager.</span
        >
      </li>
      <li class="rounded-lg border px-4 py-3">
        <span class="font-medium">2. Add a Messages passkey (optional)</span>
        <span class="block text-sm text-muted-foreground"
          >Opens your messages on this device with your fingerprint, face or device PIN. It is separate from your Unset
          passkey because messages live on their own site.</span
        >
      </li>
    </ol>
    <p class="m-0 text-sm text-muted-foreground">
      Setting up opens {new URL(data.chatUrl).host}, Unset's own site for messages. Keeping messages on a separate site
      means the keys that unlock them stay in your browser, apart from the rest of Unset. When you're done, it brings
      you back here.
    </p>{/if}
  {#snippet actions()}
    {#if ready}
      <Button href={resolve("/setup")} class="h-12">Back to setup</Button>
    {:else}
      <Button href={data.chatUrl} class="h-12">Set up messages</Button>
    {/if}
  {/snippet}
</SetupPage>
