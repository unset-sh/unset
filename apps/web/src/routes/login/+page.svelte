<script lang="ts">
  import { pending } from "#lib/components/pending.ts";
  // The sign-in form, which works without script: a handle, then the member's own server asks for their password.
  import { resolve } from "$app/paths";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import Wordmark from "#lib/components/wordmark.svelte";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
</script>

<svelte:head><title>Sign in · unset</title></svelte:head>

<main class="mx-auto flex min-h-svh w-full max-w-md flex-col justify-center gap-4 px-4">
  <Wordmark class="self-center" />
  {#if data.signedInAs !== null}
    <Card.Root class="w-full" role="region" aria-labelledby="signed-in-title">
      <Card.Header>
        <Card.Title><h1 id="signed-in-title">You are already signed in</h1></Card.Title>
        {#if data.error !== null}
          <p class="m-0 text-sm font-medium">{data.error}</p>
        {/if}
        <Card.Description>
          This browser is signed in as {data.signedInAs.handle === null
            ? "someone else"
            : `@${data.signedInAs.handle}`}. Sign out first to use another account.
        </Card.Description>
      </Card.Header>
      <Card.Footer class="flex gap-3">
        <form {@attach pending} method="POST" action="/logout"><Button type="submit">Sign out</Button></form>
        <Button href={resolve("/setup/continue")} variant="outline">Stay signed in</Button>
      </Card.Footer>
    </Card.Root>
  {:else}
    <Card.Root class="w-full" role="region" aria-labelledby="sign-in-title">
      <Card.Header>
        <Card.Title><h1 id="sign-in-title">Sign in</h1></Card.Title>
        <Card.Description>
          Enter your handle: the address of your account, like you.bsky.social. We'll send you to your account's own
          sign-in page to type your password, then bring you back here. We never see it.
        </Card.Description>
        <noscript>
          <p class="m-0 mt-2 text-sm font-medium">
            Sign-in needs JavaScript. Your account's own sign-in page, where you type your password, doesn't work
            without it.
          </p>
        </noscript>
      </Card.Header>
      <form {@attach pending} method="POST">
        <Card.Content>
          <Field.Field data-invalid={data.error !== null ? true : undefined}>
            <Field.Label for="handle">Handle</Field.Label>
            <Input
              id="handle"
              name="handle"
              type="text"
              inputmode="url"
              autocomplete="username"
              autocapitalize="none"
              spellcheck={false}
              placeholder="you.bsky.social"
              maxlength={254}
              required
              aria-invalid={data.error !== null ? true : undefined}
              aria-describedby={data.error !== null ? "sign-in-error" : undefined}
            />
            {#if data.error !== null}
              <Field.Error id="sign-in-error">{data.error}</Field.Error>
            {/if}
          </Field.Field>
        </Card.Content>
        <Card.Footer class="mt-6">
          <Button type="submit">Sign in</Button>
        </Card.Footer>
      </form>
      <form {@attach pending} method="POST" action="/login/create" class="px-6 pb-4 text-sm">
        <span class="text-muted-foreground">New here?</span>
        <Button type="submit" variant="link" class="h-auto p-0">Create an account</Button>
      </form>
      <p class="px-6 pb-6 text-sm text-muted-foreground">
        Read the <a class="underline" href={resolve("/legal/[document=legal]", { document: "terms" })}>terms</a> and the
        <a class="underline" href={resolve("/legal/[document=legal]", { document: "privacy" })}>privacy notice</a>.
      </p>
    </Card.Root>
  {/if}
</main>
