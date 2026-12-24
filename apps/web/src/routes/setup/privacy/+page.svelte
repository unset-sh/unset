<script lang="ts">
  // Setup › Privacy: who sees the member's page by default. Each choice is a whole row to tap. Saving goes on to the
  // next step left; cards that could not be moved keep the member here with Settings › Privacy's own notice.
  import { asOpened } from "#lib/shell/opened-for.ts";
  import AudienceFields from "#lib/components/privacy/audience-fields.svelte";
  import SetupPage from "#lib/setup/setup-page.svelte";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { resolve } from "$app/paths";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const error = $derived(form && "error" in form ? (form.error ?? null) : data.error);
  const current = $derived(form && "saved" in form ? (form.saved ?? null) : data.visibility);
</script>

<SetupPage
  eyebrow="Your page · Privacy"
  step="profile"
  title="Your privacy"
  description="Choose who can see your cards. Your name, picture and description are always public. You can change this later in Settings."
>
  {#if current !== null}
    <form method="POST" autocomplete="off" action={asOpened("?/visibility")} id="privacy-form" class="grid gap-4">
      <AudienceFields {current} lists={data.lists} listsError={data.listsError} />
    </form>
  {/if}
  {#if error !== null}
    <Alert.Root variant="destructive" role="alert"><Alert.Description>{error}</Alert.Description></Alert.Root>
  {/if}
  {#if form?.saved && form.unmoved && !form.finishing}
    <p role="status" class="m-0">
      {form.unmoved === 1 ? "One card is" : `${form.unmoved} cards are`} still being moved. If a card needs a choice from
      you, the editor asks you.
    </p>
  {/if}
  {#snippet actions()}
    {#if current !== null}<Button type="submit" form="privacy-form" class="h-12">Save and continue</Button>{/if}
    <Button href={resolve("/setup/profile")} variant="ghost" class="h-12">Back</Button>
  {/snippet}
</SetupPage>
