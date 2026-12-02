<script lang="ts">
  // Who sees the member's page, with no script: the audiences, the follows and friends opt-ins, and a save button. The
  // audience bounds every card's own (a card's menu, "Who sees this"); cards it makes private move into the member's
  // personal space on their PDS. The name, avatar and description stay public on the network, and the page says so.
  import AudienceFields from "#lib/components/privacy/audience-fields.svelte";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const error = $derived(form?.error ?? data.error);
  const current = $derived(form?.saved ?? data.visibility);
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
      <form method="POST" id="privacy-form" class="grid gap-4">
        <AudienceFields {current} lists={data.lists} listsError={data.listsError} />
        {#if error !== null}<Alert.Root variant="destructive" role="alert"
            ><Alert.Description>{error}</Alert.Description></Alert.Root
          >{/if}
        {#if form?.saved}<p role="status">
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
