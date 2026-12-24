<script lang="ts">
  import { settingsTitle } from "#lib/shell/settings.ts";
  import { pending } from "#lib/components/pending.ts";
  // Settings › Accessibility: motion, text size, contrast and a Read aloud button, as a plain form, so it works with no
  // script. The page the save reloads already follows the new choices: the server names them on the html element.
  import { focus } from "#lib/components/keep-focus.ts";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { NativeCheckbox } from "@unset-sh/ui/components/native-checkbox/index.js";
  import * as NativeRadioGroup from "@unset-sh/ui/components/native-radio-group/index.js";
  import { TEXT_SIZES } from "#lib/accessibility.ts";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const current = $derived(form?.saved ?? data.access);
</script>

<svelte:head><title>{settingsTitle("/(app)/settings/accessibility")}</title></svelte:head>

<Card.Root class="w-full" role="region" aria-labelledby="accessibility-title">
  <Card.Header>
    <Card.Title><h2 id="accessibility-title">Reading and motion</h2></Card.Title>
    <Card.Description
      >Make unset easier to see, read and use. These choices are saved in this browser and apply to the pages you see
      signed in.</Card.Description
    >
  </Card.Header>
  <Card.Content>
    <form {@attach pending} method="POST" autocomplete="off" id="accessibility-form" class="flex flex-col gap-6">
      <Field.Set>
        <Field.Legend>Text size</Field.Legend>
        <NativeRadioGroup.Root name="textSize" value={current.textSize} class="grid gap-3 sm:grid-cols-3">
          {#each TEXT_SIZES as choice (choice.value)}
            <Field.Label
              for="text-{choice.value}"
              class="cursor-pointer has-checked:border-ring has-checked:bg-accent *:data-[slot=field]:p-4"
            >
              <Field.Field orientation="horizontal">
                <NativeRadioGroup.Item
                  id="text-{choice.value}"
                  value={choice.value}
                  aria-labelledby="text-{choice.value}-name"
                  aria-describedby="text-{choice.value}-hint"
                />
                <span class="flex flex-1 flex-col items-start gap-1">
                  <span id="text-{choice.value}-name">{choice.label}</span>
                  <span id="text-{choice.value}-hint" class="text-xs text-muted-foreground">{choice.hint}</span>
                </span>
              </Field.Field>
            </Field.Label>
          {/each}
        </NativeRadioGroup.Root>
      </Field.Set>
      <Field.Set>
        <Field.Legend>Seeing and moving</Field.Legend>
        <Field.Group>
          <Field.Field orientation="horizontal">
            <NativeCheckbox id="reduce-motion" name="reduceMotion" checked={current.reduceMotion} />
            <Field.Content>
              <Field.Label for="reduce-motion">Reduce motion</Field.Label>
              <Field.Description
                >Stop animations and sliding transitions, even if your device allows them.</Field.Description
              >
            </Field.Content>
          </Field.Field>
          <Field.Field orientation="horizontal">
            <NativeCheckbox id="more-contrast" name="moreContrast" checked={current.moreContrast} />
            <Field.Content>
              <Field.Label for="more-contrast">More contrast</Field.Label>
              <Field.Description
                >Draw secondary text and borders darker in light mode, brighter in dark mode.</Field.Description
              >
            </Field.Content>
          </Field.Field>
          <Field.Field orientation="horizontal">
            <NativeCheckbox id="read-aloud" name="readAloud" checked={current.readAloud} />
            <Field.Content>
              <Field.Label for="read-aloud">Read aloud button</Field.Label>
              <Field.Description
                >Add a button to the top bar that reads the page, or the text you select, with a voice on your device.
                Nothing is sent anywhere. Needs JavaScript.</Field.Description
              >
            </Field.Content>
          </Field.Field>
        </Field.Group>
      </Field.Set>
      <Field.Set>
        <Field.Legend>Focus</Field.Legend>
        <Field.Field orientation="horizontal">
          <NativeCheckbox id="hide-counts" name="hideCounts" checked={current.hideCounts} />
          <Field.Content>
            <Field.Label for="hide-counts">Hide counts</Field.Label>
            <Field.Description
              >Leave the numbers off Notifications and Messages, so you look when you choose. Nothing is missed: they
              wait for you there.</Field.Description
            >
          </Field.Content>
        </Field.Field>
      </Field.Set>
      {#if form?.error}<Alert.Root variant="destructive" tabindex={-1} {@attach focus}
          ><Alert.Description>{form.error}</Alert.Description></Alert.Root
        >{/if}
      {#if form?.saved}<p role="status" tabindex="-1" {@attach focus}>Saved.</p>{/if}
    </form>
  </Card.Content>
  <Card.Footer><Button type="submit" form="accessibility-form">Save accessibility</Button></Card.Footer>
</Card.Root>
