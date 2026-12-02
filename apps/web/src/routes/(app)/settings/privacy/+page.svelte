<script lang="ts">
  // Who sees the member's profile, with no script: three choices and a save button. The choice is advisory for now:
  // it is saved but not enforced, and everything on the profile is public until AT Protocol
  // private spaces arrive. The page says so plainly instead of promising a restriction it does not apply.
  import * as Alert from "#lib/components/ui/alert/index.js";
  import { Badge } from "#lib/components/ui/badge/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import * as Field from "#lib/components/ui/field/index.js";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const error = $derived(form?.error ?? data.error);
  const current = $derived(form?.saved ?? data.visibility);

  // `live` is whether the choice changes anything today. The others stay selectable, because the preference is saved
  // for when private spaces arrive, but say plainly that they do nothing yet.
  const CHOICES = [
    {
      value: "public",
      label: "Everyone",
      live: true,
      hint: "Anyone can see your profile on unset.sh, signed in or not.",
    },
    {
      value: "signed-in",
      label: "Signed-in members",
      live: false,
      hint: "A preference only for now. Your profile stays public to everyone.",
    },
    {
      value: "owner-only",
      label: "Only you",
      live: false,
      hint: "A preference only for now. Your profile stays public to everyone.",
    },
  ] as const;
</script>

<svelte:head><title>Privacy · Unset</title></svelte:head>

<Card.Root class="w-full" role="region" aria-labelledby="privacy-title">
  <Card.Header>
    <Card.Title><h1 id="privacy-title">Who sees your profile</h1></Card.Title>
    <Card.Description>
      This is a preference. It is saved, but not enforced yet. Everything on your profile is public, to everyone on
      unset.sh and on the AT Protocol network, until private spaces arrive. Your choice will apply then.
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
                  <Field.Label for={`visibility-${choice.value}`}>
                    {choice.label}
                    {#if !choice.live}<Badge variant="outline">Needs spaces</Badge>{/if}
                  </Field.Label>
                  <Field.Description id={`visibility-${choice.value}-hint`}>{choice.hint}</Field.Description>
                </Field.Content>
              </Field.Field>
            {/each}
          </Field.Group>
        </Field.Set>
        {#if error !== null}<Alert.Root variant="destructive" class="mt-4"
            ><Alert.Description>{error}</Alert.Description></Alert.Root
          >{/if}
        {#if form?.saved}<p role="status" class="mt-4">Saved.</p>{/if}
      </form>
    {:else if error !== null}
      <Alert.Root variant="destructive"><Alert.Description>{error}</Alert.Description></Alert.Root>
    {/if}
  </Card.Content>
  <Card.Footer>
    {#if current !== null}<Button type="submit" form="privacy-form">Save</Button>{/if}
  </Card.Footer>
</Card.Root>
