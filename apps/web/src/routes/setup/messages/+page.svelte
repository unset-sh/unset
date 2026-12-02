<script lang="ts">
  // Setup › Messages, optional: what setting up messages takes, then the chat page, or Later straight into the app.
  import SetupPage from "#lib/components/setup/setup-page.svelte";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { resolve } from "$app/paths";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
</script>

<SetupPage
  eyebrow="Messages · Optional"
  title="Set up messages"
  description="Your messages are encrypted on your devices. Set them up now or come back later."
>
  <ol class="m-0 grid list-none gap-3 p-0">
    <li class="rounded-lg border px-4 py-3">
      <span class="font-medium">1. Save your recovery key</span>
      <span class="block text-sm text-muted-foreground">Keep it in your password manager.</span>
    </li>
    <li class="rounded-lg border px-4 py-3">
      <span class="font-medium">2. Add a chat passkey</span>
      <span class="block text-sm text-muted-foreground">It unlocks your messages on this device.</span>
    </li>
  </ol>
  <p class="m-0 text-sm text-muted-foreground">You can do this later from Messages or from Setup.</p>
  {#snippet actions()}
    <Button href={data.chat} class="h-12">Set up messages</Button>
    <Button href={resolve("/(app)/home")} variant="ghost" class="h-12">Later</Button>
  {/snippet}
</SetupPage>
