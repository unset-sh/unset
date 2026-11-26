<script lang="ts">
  // The member's profile, with no script: who they are, and a form to change their display name and description.
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import * as Field from "#lib/components/ui/field/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Separator } from "#lib/components/ui/separator/index.js";
  import { Textarea } from "#lib/components/ui/textarea/index.js";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const error = $derived(form?.error ?? data.error);
  /** The field a refused save was about, or null when the refusal is about the whole form. */
  const field = $derived(form?.field ?? null);
  const nameError = $derived(field === "displayName" ? error : null);
  const descriptionError = $derived(field === "description" ? error : null);
  const formError = $derived(field === null ? error : null);
</script>

<svelte:head><title>Your profile · Unset</title></svelte:head>

<main class="mx-auto flex min-h-svh w-full max-w-md items-center px-4">
  <Card.Root class="w-full" role="region" aria-labelledby="profile-title">
    <Card.Header>
      <Card.Title><h1 id="profile-title">{data.profile?.displayName ?? "Your profile"}</h1></Card.Title>
      {#if data.profile !== null}
        <Card.Description>
          {#if data.profile.handle !== undefined}@{data.profile.handle}{:else}Your handle could not be confirmed.{/if}
        </Card.Description>
      {/if}
    </Card.Header>
    <Card.Content>
      {#if data.profile !== null}
        <p class="break-all text-sm">{data.profile.did}</p>
        <Separator class="my-6" />
        <form method="POST" id="profile-form">
          <Field.Group>
            <Field.Field data-invalid={nameError !== null ? true : undefined}>
              <Field.Label for="displayName">Display name</Field.Label>
              <Input
                id="displayName"
                name="displayName"
                type="text"
                value={data.profile.displayName ?? ""}
                maxlength={640}
                autocomplete="nickname"
                aria-invalid={nameError !== null ? true : undefined}
                aria-describedby={nameError !== null ? "name-error" : "name-hint"}
              />
              <Field.Description id="name-hint">Leave it empty to remove it.</Field.Description>
              {#if nameError !== null}<Field.Error id="name-error">{nameError}</Field.Error>{/if}
            </Field.Field>
            <Field.Field data-invalid={descriptionError !== null ? true : undefined}>
              <Field.Label for="description">Description</Field.Label>
              <Textarea
                id="description"
                name="description"
                value={data.profile.description ?? ""}
                maxlength={2560}
                rows={4}
                aria-invalid={descriptionError !== null ? true : undefined}
                aria-describedby={descriptionError !== null ? "description-error" : "description-hint"}
              />
              <Field.Description id="description-hint">Up to 256 characters. Line breaks are kept.</Field.Description>
              {#if descriptionError !== null}<Field.Error id="description-error">{descriptionError}</Field.Error>{/if}
            </Field.Field>
            {#if formError !== null}<p role="alert">{formError}</p>{/if}
            {#if form?.saved}<p role="status">Saved.</p>{/if}
          </Field.Group>
        </form>
      {:else if error !== null}
        <p role="alert">{error}</p>
      {/if}
    </Card.Content>
    <Card.Footer class="flex justify-between gap-2">
      {#if data.profile !== null}
        <div class="flex gap-2">
          <Button type="submit" form="profile-form">Save</Button>
          <Button href="/settings/privacy" variant="outline">Privacy</Button>
        </div>
      {/if}
      <form method="POST" action="/logout"><Button type="submit" variant="outline">Sign out</Button></form>
    </Card.Footer>
  </Card.Root>
</main>
