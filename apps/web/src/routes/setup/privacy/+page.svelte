<script lang="ts">
  // Setup › Privacy: who sees the member's page by default. Each choice is a whole row to tap. Saving goes on to the
  // next step left; cards that could not be moved keep the member here with Settings › Privacy's own notice.
  import AudienceFields from "#lib/components/privacy/audience-fields.svelte";
  import SetupPage from "#lib/components/setup/setup-page.svelte";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { resolve } from "$app/paths";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const error = $derived(form && "error" in form ? (form.error ?? null) : data.error);
  const current = $derived(form && "saved" in form ? (form.saved ?? null) : data.visibility);
</script>

<SetupPage
  eyebrow="Profile · Privacy"
  title="Your privacy"
  description="Choose who can see new pages. You can change this on each page."
>
  {#if current !== null}
    <form method="POST" action="?/visibility" id="privacy-form" class="grid gap-4">
      <AudienceFields {current} lists={data.lists} listsError={data.listsError} onlyMe={false} />
    </form>
    <p class="m-0 text-sm text-muted-foreground">Your name, picture and bio stay public on the network.</p>
  {/if}
  {#if error !== null}
    <Alert.Root variant="destructive" role="alert"><Alert.Description>{error}</Alert.Description></Alert.Root>
  {/if}
  {#if form?.saved && form.unmoved}
    <p role="status" class="m-0">
      {form.unmoved === 1 ? "One card" : `${form.unmoved} cards`} could not be moved yet. Save again to retry.
    </p>
  {/if}
  {#snippet actions()}
    {#if current !== null}<Button type="submit" form="privacy-form" class="h-12">Save and continue</Button>{/if}
    <Button href={resolve("/setup/profile")} variant="ghost" class="h-12">Back</Button>
  {/snippet}
</SetupPage>
