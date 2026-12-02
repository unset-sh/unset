<script lang="ts">
  // Who sees the member's page, with no script: three choices and a save button. The level bounds every card's own
  // (a card's menu, "Who sees this"); cards it makes private move into the member's personal space on their PDS. The
  // name, avatar and description stay public on the network, and the page says so.
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const error = $derived(form?.error ?? data.error);
  const current = $derived(form?.saved ?? data.visibility);

  const CHOICES = [
    { value: "public", label: "Everyone", hint: "Anyone can see your page on unset.sh, signed in or not." },
    {
      value: "signed-in",
      label: "Signed-in members",
      hint: "Only people signed in to unset.sh see your cards. Your cards move into your private space.",
    },
    {
      value: "owner-only",
      label: "Only you",
      hint: "Nobody else sees your cards. Your cards move into your private space.",
    },
  ] as const;
</script>

<svelte:head><title>Privacy · Unset</title></svelte:head>

<Card.Root class="w-full" role="region" aria-labelledby="privacy-title">
  <Card.Header>
    <Card.Title><h1 id="privacy-title">Who sees your page</h1></Card.Title>
    <Card.Description>
      Your name, picture and description stay public on the AT Protocol network. Each card can also have its own level
      from its menu in the editor; the stricter of the two wins.
    </Card.Description>
  </Card.Header>
  <Card.Content>
    {#if current !== null}
      <form method="POST" id="privacy-form">
        <Field.Set>
          <Field.Legend>Show my page to</Field.Legend>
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
        {#if form?.saved}<p role="status" class="mt-4">
            Saved.{#if form.unmoved}
              {form.unmoved === 1 ? "One card" : `${form.unmoved} cards`} could not be moved yet. Save again to retry.
            {/if}
          </p>{/if}
      </form>
    {:else if error !== null}
      <Alert.Root variant="destructive"><Alert.Description>{error}</Alert.Description></Alert.Root>
    {/if}
  </Card.Content>
  <Card.Footer>
    {#if current !== null}<Button type="submit" form="privacy-form">Save</Button>{/if}
  </Card.Footer>
</Card.Root>
