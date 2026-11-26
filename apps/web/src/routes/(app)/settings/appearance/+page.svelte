<script lang="ts">
  // Settings › Appearance: dark or light, as a plain form, so it works with no script (the old app's theme form,
  // Undefined6799/unset@0bb11e9 interfaces/web/src/routes/+layout.svelte `themeForm`). The page the save reloads is
  // drawn in the new theme by the server. "Same as this device" follows the device's light or dark preference (brand's system theme).
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import * as Field from "#lib/components/ui/field/index.js";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const current = $derived(form?.saved ?? data.theme);

  const CHOICES = [
    { value: "dark", label: "Dark" },
    { value: "light", label: "Light" },
    { value: "system", label: "Same as this device" },
  ] as const;
</script>

<svelte:head><title>Appearance · Unset</title></svelte:head>

<Card.Root class="w-full" role="region" aria-labelledby="appearance-title">
  <Card.Header>
    <Card.Title><h1 id="appearance-title">Appearance</h1></Card.Title>
    <Card.Description>How unset.sh looks in this browser.</Card.Description>
  </Card.Header>
  <Card.Content>
    <form method="POST" id="appearance-form">
      <Field.Set>
        <Field.Legend>Theme</Field.Legend>
        <Field.Group>
          {#each CHOICES as choice (choice.value)}
            <Field.Field orientation="horizontal">
              <input
                type="radio"
                id={`theme-${choice.value}`}
                name="theme"
                value={choice.value}
                checked={current === choice.value}
              />
              <Field.Label for={`theme-${choice.value}`}>{choice.label}</Field.Label>
            </Field.Field>
          {/each}
        </Field.Group>
      </Field.Set>
      {#if form?.error}<p role="alert" class="mt-4">{form.error}</p>{/if}
      {#if form?.saved}<p role="status" class="mt-4">Saved.</p>{/if}
    </form>
  </Card.Content>
  <Card.Footer><Button type="submit" form="appearance-form">Save</Button></Card.Footer>
</Card.Root>
