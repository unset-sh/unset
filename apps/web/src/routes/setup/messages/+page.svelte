<script lang="ts">
  // Setup › Messages: what setting up messages takes, then the chat page. The recovery key is required, the passkey not.
  import SetupPage from "#lib/components/setup/setup-page.svelte";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
</script>

<SetupPage
  eyebrow="Messages"
  step="messages"
  title="Set up messages"
  description="Your messages are encrypted on your devices. Save your recovery key to finish setting up."
>
  {#if data.state === "needs_attention"}
    <Alert.Root role="status">
      <Alert.Description>
        Your messages setup stopped before it finished, so messages aren't ready yet. Open Messages to see what's left.
      </Alert.Description>
    </Alert.Root>
  {/if}
  <ol class="m-0 grid list-none gap-3 p-0">
    <li class="rounded-lg border px-4 py-3">
      <span class="font-medium">1. Save your recovery key</span>
      <span class="block text-sm text-muted-foreground">Keep it in your password manager.</span>
    </li>
    <li class="rounded-lg border px-4 py-3">
      <span class="font-medium">2. Add a chat passkey (optional)</span>
      <span class="block text-sm text-muted-foreground">It unlocks your messages on this device.</span>
    </li>
  </ol>
  {#snippet actions()}
    <Button href={data.setupUrl} class="h-12">Set up messages</Button>
  {/snippet}
</SetupPage>
