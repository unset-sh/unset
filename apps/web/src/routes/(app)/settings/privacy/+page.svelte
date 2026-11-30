<script lang="ts">
  // Who sees the member's profile, with no script: three choices and a save button. The records stay public on the
  // AT Protocol network whatever is chosen, so the page says what the choice does and what it cannot do.
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import * as Field from "#lib/components/ui/field/index.js";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const error = $derived(form?.error ?? data.error);
  const current = $derived(form?.saved ?? data.visibility);

  const CHOICES = [
    { value: "public", label: "Everyone", hint: "Anyone can see your profile on unset.sh, signed in or not." },
    {
      value: "signed-in",
      label: "Signed-in members",
      hint: "Saved for later. The public page still shows your name and description to everyone.",
    },
    {
      value: "owner-only",
      label: "Only you",
      hint: "Saved for later. The public page still shows your name and description to everyone.",
    },
  ] as const;
</script>

<svelte:head><title>Privacy · Unset</title></svelte:head>

<Card.Root class="w-full" role="region" aria-labelledby="privacy-title">
  <Card.Header>
    <Card.Title><h1 id="privacy-title">Who sees your profile</h1></Card.Title>
    <Card.Description>
      Your name and description on your public page are shown to everyone. This choice is saved for the rest of your
      profile. The record stays public on the AT Protocol network, and other apps can still read it.
    </Card.Description>
  </Card.Header>
  <Card.Content>
    {#if current !== null}
      <form method="POST" id="privacy-form">
        <Field.Set>
          <Field.Legend>Show my profile to</Field.Legend>
          <Field.Group>
            {#each CHOICES as choice (choice.value)}
              <Field.Field orientation="horizontal">
                <input
                  type="radio"
                  id={`visibility-${choice.value}`}
                  name="visibility"
                  value={choice.value}
                  checked={current === choice.value}
                  aria-describedby={`visibility-${choice.value}-hint`}
                />
                <Field.Content>
                  <Field.Label for={`visibility-${choice.value}`}>{choice.label}</Field.Label>
                  <Field.Description id={`visibility-${choice.value}-hint`}>{choice.hint}</Field.Description>
                </Field.Content>
              </Field.Field>
            {/each}
          </Field.Group>
        </Field.Set>
        {#if error !== null}<p role="alert" class="mt-4">{error}</p>{/if}
        {#if form?.saved}<p role="status" class="mt-4">Saved.</p>{/if}
      </form>
    {:else if error !== null}
      <p role="alert">{error}</p>
    {/if}
  </Card.Content>
  <Card.Footer>
    {#if current !== null}<Button type="submit" form="privacy-form">Save</Button>{/if}
  </Card.Footer>
</Card.Root>
