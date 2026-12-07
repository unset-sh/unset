<script lang="ts">
  // Found a community: its name and the first part of its handle. Plain form, so it works with no script.
  import { enhance } from "$app/forms";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import { keepFocus } from "#lib/components/keep-focus.ts";
  import type { PageProps } from "./$types";

  let { form }: PageProps = $props();
</script>

<svelte:head><title>New community · Unset</title></svelte:head>

<Card.Root class="mx-auto w-full max-w-lg" role="region" aria-labelledby="new-community-title">
  <Card.Header>
    <Card.Title><h1 id="new-community-title">New community</h1></Card.Title>
    <Card.Description>
      A community has its own page and its own members. You are its owner, and you can invite others once it exists.
    </Card.Description>
  </Card.Header>
  <Card.Content>
    <form method="POST" use:enhance={keepFocus} class="flex flex-col gap-4">
      {#if form?.error}
        <Alert.Root variant="destructive" role="alert"><Alert.Description>{form.error}</Alert.Description></Alert.Root>
      {/if}
      <Field.Field>
        <Field.Label for="community-name">Name</Field.Label>
        <Input id="community-name" name="name" required maxlength={64} value={form?.name ?? ""} autocomplete="off" />
      </Field.Field>
      <Field.Field>
        <Field.Label for="community-handle">Handle</Field.Label>
        <Input
          id="community-handle"
          name="handle"
          required
          minlength={3}
          maxlength={30}
          pattern="[a-z0-9][a-z0-9\-]*[a-z0-9]"
          value={form?.handle ?? ""}
          autocomplete="off"
          aria-describedby="community-handle-help"
        />
        <Field.Description id="community-handle-help">
          3 to 30 lowercase letters, digits or hyphens. It becomes the community's address.
        </Field.Description>
      </Field.Field>
      <div><Button type="submit">Create community</Button></div>
    </form>
  </Card.Content>
</Card.Root>
