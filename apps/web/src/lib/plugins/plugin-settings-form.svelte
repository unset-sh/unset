<script lang="ts">
  // A plugin's options, drawn by Core from its manifest's `settings`: a checkbox for a toggle, a line of text, or a
  // select of its choices. A plain form, so it works with no script; an unticked box sends nothing and saves as off. Sent
  // as multipart: URL encoding makes nine bytes of a sign that takes three, too many for texts a plugin may ask for.
  import { asOpened } from "#lib/shell/opened-for.ts";
  import { enhance } from "$app/forms";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { NativeCheckbox } from "@unset-sh/ui/components/native-checkbox/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import * as NativeSelect from "@unset-sh/ui/components/ui/native-select/index.js";
  import type { Setting } from "@unset-sh/plugin-contract";
  import { INSTALLATION_FIELD, settingField } from "./settings-fields.ts";

  type Props = {
    title: string;
    settings: readonly Setting[];
    values: Readonly<Record<string, boolean | string>>;
    /** Names the installation these are the options of; saving sends it back. */
    version: string;
    saved: boolean;
    error: string | null;
  };
  let { title, settings, values, version, saved, error }: Props = $props();
  const id = (key: string) => `plugin-setting-${key}`;
</script>

<form
  method="POST"
  enctype="multipart/form-data"
  autocomplete="off"
  action={asOpened("?/settings")}
  use:enhance
  class="flex flex-col gap-3"
  aria-labelledby="plugin-options"
>
  <input type="hidden" name={INSTALLATION_FIELD} value={version} />
  <Field.Set>
    <Field.Legend id="plugin-options">{title} options</Field.Legend>
    {#each settings as setting (setting.key)}
      {#if setting.kind === "toggle"}
        <Field.Field orientation="horizontal">
          <NativeCheckbox
            id={id(setting.key)}
            name={settingField(setting.key)}
            value="on"
            checked={values[setting.key] === true}
          />
          <Field.Content>
            <Field.Label for={id(setting.key)}>{setting.label}</Field.Label>
            {#if setting.description}<Field.Description>{setting.description}</Field.Description>{/if}
          </Field.Content>
        </Field.Field>
      {:else}
        <Field.Field>
          <Field.Label for={id(setting.key)}>{setting.label}</Field.Label>
          {#if setting.kind === "text"}
            <Input
              id={id(setting.key)}
              name={settingField(setting.key)}
              value={String(values[setting.key] ?? "")}
              maxlength={setting.maxLength}
            />
          {:else}
            <NativeSelect.Root
              id={id(setting.key)}
              name={settingField(setting.key)}
              value={String(values[setting.key] ?? "")}
            >
              {#each setting.choices as choice (choice)}<NativeSelect.Option value={choice}
                  >{choice}</NativeSelect.Option
                >{/each}
            </NativeSelect.Root>
          {/if}
          {#if setting.description}<Field.Description>{setting.description}</Field.Description>{/if}
        </Field.Field>
      {/if}
    {/each}
  </Field.Set>
  {#if error !== null}
    <Alert.Root variant="destructive"><Alert.Description>{error}</Alert.Description></Alert.Root>
  {:else if saved}
    <p role="status" class="text-sm">Options saved.</p>
  {/if}
  <div><Button type="submit" variant="outline">Save options</Button></div>
</form>
