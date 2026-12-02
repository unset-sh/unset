<script lang="ts">
  // Confirming the email, with no script: two plain forms, a check and a sign-out. unset.sh never sees the address
  // and sends no mail; the member's sign-in server (whichever holds their AT Protocol account) confirms it.
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import { resolve } from "$app/paths";
  import type { PageProps } from "./$types";

  let { form }: PageProps = $props();
</script>

<svelte:head><title>Confirm your email · Unset</title></svelte:head>

<main class="mx-auto flex min-h-svh w-full max-w-md items-center px-4">
  <Card.Root class="w-full" role="region" aria-labelledby="verify-email-title">
    <Card.Header>
      <Card.Title><h1 id="verify-email-title">Confirm your email</h1></Card.Title>
      <Card.Description>
        unset.sh is open to accounts with a confirmed email address. Your sign-in server says yours is not confirmed
        yet.
      </Card.Description>
    </Card.Header>
    <Card.Content class="grid gap-3 text-sm">
      <p class="m-0">
        Your sign-in server is the service that holds your account and your password, where you typed it to sign in. It
        keeps your email address and confirms it; unset.sh only asks it whether that is done. unset.sh never sees the
        address and sends you no mail.
      </p>
      <p class="m-0">
        Look for the confirmation message your sign-in server sent you, or open your account settings with that service
        to send a new one. Once you have confirmed it, check again here.
      </p>
      <p class="m-0">
        You can also <a class="underline" href={resolve("/(app)/settings/account")}>delete your unset.sh account</a>.
      </p>
      {#if form?.notice === "still_unconfirmed"}
        <Alert.Root>
          <Alert.Description>Your sign-in server still says your email is not confirmed.</Alert.Description>
        </Alert.Root>
      {:else if form?.notice === "unavailable"}
        <Alert.Root variant="destructive">
          <Alert.Description>Your sign-in server did not answer just now. Try again in a minute.</Alert.Description>
        </Alert.Root>
      {/if}
    </Card.Content>
    <Card.Footer class="mt-6 flex flex-wrap gap-3">
      <form method="POST">
        <Button type="submit">Check again</Button>
      </form>
      <form method="POST" action="/logout">
        <Button type="submit" variant="outline"><Icon name="signout" size={16} />Sign out</Button>
      </form>
    </Card.Footer>
  </Card.Root>
</main>
