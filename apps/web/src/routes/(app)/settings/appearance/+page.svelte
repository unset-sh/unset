<script lang="ts">
  import { settingsTitle } from "#lib/shell/settings.ts";
  import { pending } from "#lib/components/pending.ts";
  // Settings › Appearance: dark or light, as a plain form, so it works with no script. The page the save reloads is
  // drawn in the new theme by the server. "System" follows the device's light or dark preference (brand's system theme).
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import * as NativeRadioGroup from "@unset-sh/ui/components/native-radio-group/index.js";
  import { focus } from "#lib/components/keep-focus.ts";
  import { THEMES } from "#lib/theme.ts";
  import { ACCENTS, DEFAULT_STYLE, TYPOGRAPHY } from "#lib/page-style/choices.ts";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const current = $derived(form?.saved ?? data.theme);
  const look = $derived(form?.styleSaved ?? data.pageStyle ?? DEFAULT_STYLE);
</script>

<svelte:head><title>{settingsTitle("/(app)/settings/appearance")}</title></svelte:head>

<Card.Root class="w-full" role="region" aria-labelledby="appearance-title">
  <Card.Header>
    <Card.Title><h2 id="appearance-title">Colour theme</h2></Card.Title>
    <Card.Description
      >Choose a theme, or let Unset follow your device. This preference is saved in this browser.</Card.Description
    >
  </Card.Header>
  <Card.Content>
    <form {@attach pending} method="POST" id="appearance-form">
      <Field.Set>
        <Field.Legend class="sr-only">Theme</Field.Legend>
        <NativeRadioGroup.Root name="theme" value={current} class="grid gap-3 sm:grid-cols-3">
          {#each THEMES as choice (choice.value)}
            <Field.Field
              orientation="horizontal"
              class="relative rounded-md border p-4 has-checked:border-ring has-checked:bg-accent"
            >
              <NativeRadioGroup.Item id={`theme-${choice.value}`} value={choice.value} />
              <Field.Label
                for={`theme-${choice.value}`}
                class="flex flex-1 flex-col items-start gap-1 after:absolute after:inset-0 after:content-['']"
              >
                <span>{choice.label}</span>
                <span class="text-xs text-muted-foreground"
                  >{choice.value === "system"
                    ? "Match your device"
                    : choice.value === "dark"
                      ? "Dark background"
                      : "Light background"}</span
                >
              </Field.Label>
            </Field.Field>
          {/each}
        </NativeRadioGroup.Root>
      </Field.Set>
      {#if form?.error}<Alert.Root variant="destructive" class="mt-4" tabindex={-1} {@attach focus}
          ><Alert.Description>{form.error}</Alert.Description></Alert.Root
        >{/if}
      {#if form?.saved}<p role="status" tabindex="-1" class="mt-4" {@attach focus}>Saved.</p>{/if}
    </form>
  </Card.Content>
  <Card.Footer><Button type="submit" form="appearance-form">Save appearance</Button></Card.Footer>
</Card.Root>

<Card.Root class="w-full" role="region" aria-labelledby="look-title">
  <Card.Header>
    <Card.Title><h2 id="look-title">Your page's look</h2></Card.Title>
    <Card.Description
      >Pick a colour and a typeface for your page. Everyone who visits sees them, and they travel with your account.</Card.Description
    >
  </Card.Header>
  {#if data.pageStyle || form?.styleSaved}
    <Card.Content>
      <form {@attach pending} method="POST" id="look-form" class="flex flex-col gap-6">
        <input type="hidden" name="was-accent" value={look.accent} />
        <input type="hidden" name="was-typography" value={look.typography} />
        <Field.Set>
          <Field.Legend>Colour</Field.Legend>
          <NativeRadioGroup.Root name="accent" value={look.accent} class="flex flex-wrap gap-3">
            {#each ACCENTS as choice (choice.value)}
              <Field.Field
                orientation="horizontal"
                class="relative w-auto rounded-md border py-2 pr-4 pl-3 has-checked:border-ring has-checked:bg-accent"
              >
                <NativeRadioGroup.Item id={`accent-${choice.value}`} value={choice.value} />
                <Field.Label
                  for={`accent-${choice.value}`}
                  class="flex items-center gap-2 after:absolute after:inset-0 after:content-['']"
                >
                  <span data-page-accent={choice.value} class="size-4 rounded-full bg-link" aria-hidden="true"></span>
                  <span>{choice.label}</span>
                </Field.Label>
              </Field.Field>
            {/each}
          </NativeRadioGroup.Root>
        </Field.Set>
        <Field.Set>
          <Field.Legend>Typeface</Field.Legend>
          <NativeRadioGroup.Root
            name="typography"
            value={look.typography}
            class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
          >
            {#each TYPOGRAPHY as choice (choice.value)}
              <Field.Field
                orientation="horizontal"
                class="relative rounded-md border p-4 has-checked:border-ring has-checked:bg-accent"
              >
                <NativeRadioGroup.Item id={`type-${choice.value}`} value={choice.value} />
                <Field.Label
                  for={`type-${choice.value}`}
                  class="flex flex-1 flex-col items-start gap-1 after:absolute after:inset-0 after:content-['']"
                >
                  <span data-page-type={choice.value} class="flex flex-col gap-0.5">
                    <span class="font-heading text-lg">{choice.label}</span>
                    <span class="text-sm">The quick brown fox</span>
                  </span>
                  <span class="text-xs text-muted-foreground">{choice.hint}</span>
                </Field.Label>
              </Field.Field>
            {/each}
          </NativeRadioGroup.Root>
        </Field.Set>
        {#if form?.styleError}<Alert.Root variant="destructive" tabindex={-1} {@attach focus}
            ><Alert.Description>{form.styleError}</Alert.Description></Alert.Root
          >{/if}
        {#if form?.styleSaved}<p role="status" tabindex="-1" {@attach focus}>Saved. Your page shows it now.</p>{/if}
      </form>
    </Card.Content>
    <Card.Footer><Button type="submit" form="look-form">Save your page's look</Button></Card.Footer>
  {:else}
    <Card.Content>
      <Alert.Root variant="destructive"
        ><Alert.Description>{form?.styleError ?? data.styleError}</Alert.Description></Alert.Root
      >
    </Card.Content>
  {/if}
</Card.Root>
