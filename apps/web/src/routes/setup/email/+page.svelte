<script lang="ts">
  // Confirming the email, with no script needed: a check and a sign-out. unset.sh never sees the address and sends no
  // mail; the member's sign-in server (whichever holds their AT Protocol account) confirms it.
  // The link opens the account page an AT Protocol sign-in server serves (@atproto/oauth-provider's /account), seen on
  // the local PDS; a server without one still answers at its origin.
  import SetupPage from "#lib/components/setup/setup-page.svelte";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { resolve } from "$app/paths";
  import type { Attachment } from "svelte/attachments";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const host = $derived(data.server === null ? null : new URL(data.server).host);
  const focus: Attachment<HTMLElement> = (node) => node.focus();
</script>

<SetupPage
  eyebrow="Account · Email needed"
  title={form?.notice === "still_unconfirmed"
    ? "Your email isn't confirmed yet"
    : form?.notice === "unavailable"
      ? "We couldn't check right now"
      : "Confirm your email"}
  description={form?.notice === "unavailable"
    ? "Your sign-in server didn't answer. Your progress is saved."
    : "Your sign-in server hasn't confirmed your email yet."}
>
  <p class="m-0">
    Your sign-in server is the service that holds your account and your password. Look for the confirmation message it
    sent you, or open your account settings there to send a new one. Then check again here.
  </p>
  <p class="m-0 text-sm text-muted-foreground">Unset doesn't send this email and never sees your address.</p>
  {#if form?.notice === "still_unconfirmed"}
    <Alert.Root role="status" tabindex={-1} {@attach focus}>
      <Alert.Description>Your sign-in server still says your email isn't confirmed.</Alert.Description>
    </Alert.Root>
  {:else if form?.notice === "unavailable"}
    <Alert.Root variant="destructive" role="alert" tabindex={-1} {@attach focus}>
      <Alert.Description>Try again in a minute.</Alert.Description>
    </Alert.Root>
  {/if}
  <p class="m-0 text-sm">
    You can also <a class="underline" href={resolve("/(app)/settings/account")}>delete your unset.sh account</a>.
  </p>
  {#snippet actions()}
    {#if data.server !== null}
      <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the member's own server, on its own origin -->
      <Button href={`${data.server}/account`} target="_blank" rel="noopener" variant="outline" class="h-12"
        >Open {host}<span class="sr-only"> (opens in a new tab)</span></Button
      >
    {/if}
    <form method="POST" class="grid">
      <Button type="submit" class="h-12">Check again</Button>
    </form>
    <form method="POST" action="/logout" class="grid">
      <Button type="submit" variant="ghost" class="h-12">Sign out</Button>
    </form>
  {/snippet}
</SetupPage>
