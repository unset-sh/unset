<script lang="ts">
  // Setup › Privacy: who sees the member's page by default. Each choice is a whole row to tap. Saving goes on to the
  // next step left; cards that could not be moved keep the member here with Settings › Privacy's own notice.
  // shortcut: offers today's two levels for a new member (public, only me); switch to Public / Followers / Friends /
  // People I choose and the follows and friends opt-ins once the privacy thread's /me/page/audience and
  // /me/preferences land.
  import SetupPage from "#lib/components/setup/setup-page.svelte";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { resolve } from "$app/paths";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const error = $derived(form?.error ?? data.error);
  const current = $derived(form?.saved ?? data.visibility);

  const CHOICES = [
    { value: "public", label: "Public", hint: "Anyone can see your page." },
    { value: "owner-only", label: "Only me", hint: "Nobody else sees your cards until you share them." },
  ] as const;
</script>

<SetupPage
  eyebrow="Profile · Privacy"
  title="Your privacy"
  description="Choose who can see your page. You can change this for each card later."
>
  {#if current !== null}
    <form method="POST" id="privacy-form">
      <fieldset class="m-0 grid gap-3 border-0 p-0">
        <legend class="sr-only">Who can see your page</legend>
        {#each CHOICES as choice (choice.value)}
          <label
            class="flex min-h-14 cursor-pointer items-center gap-3 rounded-lg border px-4 py-3 has-checked:border-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring"
          >
            <input
              type="radio"
              name="visibility"
              value={choice.value}
              checked={current === choice.value}
              required
              class="size-5 accent-foreground"
            />
            <span class="grid">
              <span class="font-medium">{choice.label}</span>
              <span class="text-sm text-muted-foreground">{choice.hint}</span>
            </span>
          </label>
        {/each}
      </fieldset>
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
