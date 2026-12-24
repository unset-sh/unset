<script lang="ts">
  import { asOpened } from "#lib/shell/opened-for.ts";
  import { settingsTitle } from "#lib/shell/settings.ts";
  import { pending } from "#lib/components/pending.ts";
  // Settings › Appearance: the theme and the page's look, each a form saved on its own. With no script each is a plain
  // post, and the page it reloads is drawn in the new theme by the server. With script a save stays on the page, so the
  // other form's unsaved choices, and any made while the save is out, are kept. "System" follows the device's light or
  // dark preference (brand's system theme).
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import * as NativeRadioGroup from "@unset-sh/ui/components/native-radio-group/index.js";
  import { tick, untrack } from "svelte";
  import { enhance, type SubmitFunction } from "$app/forms";
  import { resolve } from "$app/paths";
  import { focus } from "#lib/components/keep-focus.ts";
  import { openedVersion } from "#lib/opened-version.svelte.ts";
  import LoadProblem from "#lib/components/load-problem/load-problem.svelte";
  import { type Theme, THEMES, wearTheme } from "#lib/theme.ts";
  import { ACCENTS, DEFAULT_STYLE, type PageStyle, TYPOGRAPHY } from "#lib/page-style/choices.ts";
  import type { ActionData, PageProps } from "./$types";

  let { data, form }: PageProps = $props();

  /** The look and the version of it, which its save names; null when the last save named none. */
  type OwnStyle = PageStyle & { readonly cid: string | null };
  /** The answers' fields, whichever of them the last save gave. */
  type Answer = {
    saved?: Theme;
    unchanged?: boolean;
    error?: string;
    styleSaved?: OwnStyle;
    styleError?: string;
    attempted?: Partial<PageStyle>;
    current?: OwnStyle;
    opened?: OwnStyle;
    noPage?: boolean;
  };
  /** What a form says of its last save. A page that loaded with it moves focus there; one said in place does not. */
  type Said = { error?: string; saved?: string; newer?: PageStyle | undefined; noPage?: boolean; loaded?: boolean };
  const NOT_THROUGH = "That didn't go through. Try again in a moment. Your choices are still here.";

  const themeSaid = (answer: Answer): Said =>
    answer.error !== undefined
      ? { error: answer.error }
      : answer.saved !== undefined
        ? { saved: answer.unchanged ? "No changes." : "Saved." }
        : {};
  const lookSaid = (answer: Answer): Said =>
    answer.styleError !== undefined
      ? { error: answer.styleError, newer: answer.current, noPage: answer.noPage === true }
      : answer.styleSaved !== undefined
        ? { saved: answer.unchanged ? "No changes." : "Saved. Your page shows it now." }
        : {};

  // Each form: what is saved, what was chosen over it, and what its last save said. A plain post loads the page anew, so
  // its answer is read once; a reload of the data alone (the palette's theme) keeps the choices.
  const loaded = untrack(() => (form ?? {}) as Answer);
  let theme = $derived<Theme>(data.theme);
  let themeChosen = $state<Theme | null>(null);
  let themeNote = $state.raw<Said>({ ...themeSaid(loaded), loaded: true });
  let lookChosen = $state.raw<Partial<PageStyle>>(loaded.attempted ?? {});
  /** The look as last read or saved: a read that fails later keeps the form. */
  const openedLook = openedVersion<OwnStyle>({
    read: () => data.pageStyle,
    first: loaded.current ?? loaded.styleSaved ?? loaded.opened ?? null,
    unsaved: () => Object.keys(lookChosen).length > 0,
    same: (one, other) => one.accent === other.accent && one.typography === other.typography,
  });
  const look = $derived(openedLook.current);
  let lookNote = $state.raw<Said>({ ...lookSaid(loaded), loaded: true });
  const shown = $derived<PageStyle>({ ...(look ?? DEFAULT_STYLE), ...lookChosen });
  /** The form whose save is out: a second submit of it waits for the answer. */
  let saving = $state({ theme: false, look: false });

  const answerOf = (result: { data?: unknown }) => (result.data ?? {}) as Answer & ActionData;

  const saveTheme: SubmitFunction = ({ cancel }) => {
    if (saving.theme) return cancel();
    saving.theme = true;
    themeNote = {};
    const sent = themeChosen;
    return async ({ result, update }) => {
      saving.theme = false;
      if (result.type === "redirect") return update();
      if (result.type === "error") {
        themeNote = { error: NOT_THROUGH };
        return;
      }
      const answer = answerOf(result);
      if (answer.saved !== undefined) {
        theme = answer.saved;
        wearTheme(answer.saved);
        // A choice made since the submit is not saved yet.
        if (themeChosen !== sent) return;
        themeChosen = null;
      }
      themeNote = themeSaid(answer);
    };
  };

  const saveLook: SubmitFunction = ({ cancel }) => {
    if (saving.look) return cancel();
    saving.look = true;
    lookNote = {};
    const sent = lookChosen;
    return async ({ result, update }) => {
      saving.look = false;
      if (result.type === "redirect") return update();
      if (result.type === "error") {
        lookNote = { error: NOT_THROUGH };
        return;
      }
      const answer = answerOf(result);
      if (answer.current !== undefined) openedLook.current = answer.current;
      if (answer.styleSaved !== undefined) {
        openedLook.current = answer.styleSaved;
        // A choice made since the submit is not saved yet.
        if (lookChosen !== sent) return;
        lookChosen = {};
      }
      lookNote = lookSaid(answer);
    };
  };

  const chooseTheme = (value: string) => {
    themeChosen = value as Theme;
    themeNote = {};
  };
  const chooseLook = (choice: Partial<PageStyle>) => {
    lookChosen = { ...lookChosen, ...choice };
    lookNote = {};
  };
  /** After a conflict: what the page has now, in place of what was chosen here. */
  const useNewer = async (event: MouseEvent) => {
    event.preventDefault();
    lookChosen = {};
    lookNote = {};
    await tick();
    document.querySelector<HTMLElement>("#look-form input:checked")?.focus();
  };
  const labelOf = (choices: readonly { value: string; label: string }[], value: string) =>
    choices.find((choice) => choice.value === value)?.label ?? value;

  /** An option is its radio's own label, so the radio, the words and the space around them all choose it. */
  const OPTION = "cursor-pointer has-checked:border-ring has-checked:bg-accent *:data-[slot=field]:p-4";
</script>

<svelte:head><title>{settingsTitle("/(app)/settings/appearance")}</title></svelte:head>

<Card.Root class="w-full" role="region" aria-labelledby="appearance-title">
  <Card.Header>
    <Card.Title><h2 id="appearance-title">Colour theme</h2></Card.Title>
    <Card.Description
      >Choose a theme, or let unset follow your device. This preference is saved in this browser.</Card.Description
    >
  </Card.Header>
  <Card.Content>
    <form
      {@attach pending}
      method="POST"
      autocomplete="off"
      action={asOpened("")}
      id="appearance-form"
      aria-busy={saving.theme}
      use:enhance={saveTheme}
    >
      <Field.Set>
        <Field.Legend class="sr-only">Theme</Field.Legend>
        <NativeRadioGroup.Root
          name="theme"
          bind:value={() => themeChosen ?? theme, chooseTheme}
          class="grid gap-3 sm:grid-cols-3"
        >
          {#each THEMES as choice (choice.value)}
            <Field.Label for={`theme-${choice.value}`} class={OPTION}>
              <Field.Field orientation="horizontal">
                <NativeRadioGroup.Item
                  id={`theme-${choice.value}`}
                  value={choice.value}
                  aria-labelledby={`theme-${choice.value}-name`}
                  aria-describedby={`theme-${choice.value}-hint`}
                />
                <span class="flex flex-1 flex-col items-start gap-1">
                  <span id={`theme-${choice.value}-name`}>{choice.label}</span>
                  <span id={`theme-${choice.value}-hint`} class="text-xs text-muted-foreground"
                    >{choice.value === "system"
                      ? "Match your device"
                      : choice.value === "dark"
                        ? "Dark background"
                        : "Light background"}</span
                  >
                </span>
              </Field.Field>
            </Field.Label>
          {/each}
        </NativeRadioGroup.Root>
      </Field.Set>
      {#if themeNote.error}<Alert.Root
          variant="destructive"
          class="mt-4"
          tabindex={-1}
          {@attach themeNote.loaded && focus}><Alert.Description>{themeNote.error}</Alert.Description></Alert.Root
        >{/if}
      {@render status(themeNote, "mt-4")}
    </form>
  </Card.Content>
  <Card.Footer><Button type="submit" form="appearance-form">Save theme</Button></Card.Footer>
</Card.Root>

<Card.Root class="w-full" role="region" aria-labelledby="look-title">
  <Card.Header>
    <Card.Title><h2 id="look-title">Your page's look</h2></Card.Title>
    <noscript
      ><p class="text-sm">
        This saves on its own, apart from the theme. Save one before you change the other.
      </p></noscript
    >
    <Card.Description
      >Pick a colour and a typeface for your page. Everyone who visits sees them, and they travel with your account.</Card.Description
    >
  </Card.Header>
  {#if look !== null}
    <Card.Content>
      <form
        {@attach pending}
        method="POST"
        autocomplete="off"
        action={asOpened("")}
        id="look-form"
        class="flex flex-col gap-6"
        aria-busy={saving.look}
        use:enhance={saveLook}
      >
        <input type="hidden" name="was-accent" value={look.accent} />
        <input type="hidden" name="was-typography" value={look.typography} />
        {#if look.cid !== null}<input type="hidden" name="was-cid" value={look.cid} />{/if}
        <Field.Set>
          <Field.Legend>Colour</Field.Legend>
          <NativeRadioGroup.Root
            name="accent"
            bind:value={() => shown.accent, (accent) => chooseLook({ accent: accent as PageStyle["accent"] })}
            class="flex flex-wrap gap-3"
          >
            {#each ACCENTS as choice (choice.value)}
              <Field.Label
                for={`accent-${choice.value}`}
                class={[
                  OPTION,
                  "has-[>[data-slot=field]]:w-auto *:data-[slot=field]:py-2 *:data-[slot=field]:pr-4 *:data-[slot=field]:pl-3",
                ]}
              >
                <Field.Field orientation="horizontal">
                  <NativeRadioGroup.Item
                    id={`accent-${choice.value}`}
                    value={choice.value}
                    aria-labelledby={`accent-${choice.value}-name`}
                  />
                  <span class="flex items-center gap-2">
                    <span data-page-accent={choice.value} class="size-4 rounded-full bg-link" aria-hidden="true"></span>
                    <span id={`accent-${choice.value}-name`}>{choice.label}</span>
                  </span>
                </Field.Field>
              </Field.Label>
            {/each}
          </NativeRadioGroup.Root>
        </Field.Set>
        <Field.Set>
          <Field.Legend>Typeface</Field.Legend>
          <NativeRadioGroup.Root
            name="typography"
            bind:value={
              () => shown.typography, (typography) => chooseLook({ typography: typography as PageStyle["typography"] })
            }
            class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
          >
            {#each TYPOGRAPHY as choice (choice.value)}
              <Field.Label for={`type-${choice.value}`} class={OPTION}>
                <Field.Field orientation="horizontal">
                  <NativeRadioGroup.Item
                    id={`type-${choice.value}`}
                    value={choice.value}
                    aria-labelledby={`type-${choice.value}-name`}
                    aria-describedby={`type-${choice.value}-hint`}
                  />
                  <span class="flex flex-1 flex-col items-start gap-1">
                    <span data-page-type={choice.value} class="flex flex-col gap-0.5">
                      <span id={`type-${choice.value}-name`} class="font-heading text-lg">{choice.label}</span>
                      <span class="text-sm">The quick brown fox</span>
                    </span>
                    <span id={`type-${choice.value}-hint`} class="text-xs text-muted-foreground">{choice.hint}</span>
                  </span>
                </Field.Field>
              </Field.Label>
            {/each}
          </NativeRadioGroup.Root>
        </Field.Set>
        {#if lookNote.error}<Alert.Root variant="destructive" tabindex={-1} {@attach lookNote.loaded && focus}
            ><Alert.Description>
              <p>{lookNote.error}</p>
              <!-- A page that is gone, or whose level was chosen before it was made, takes no card until that is chosen
                again, and the save cannot tell which it is without another read. So both ways are named. -->
              {#if lookNote.noPage}
                {#if data.ownActor}<p>
                    <a href={resolve("/(app)/me/@[actor=actor]", { actor: data.ownActor })} target="_blank"
                      >Add a first card (opens in a new tab)</a
                    >
                  </p>{/if}
                <p>
                  <a href={resolve("/(app)/settings/privacy")} target="_blank"
                    >Choose who can see your page (opens in a new tab)</a
                  >
                </p>
              {/if}
              {#if lookNote.newer}<p>
                  {`Your page now has the colour ${labelOf(ACCENTS, lookNote.newer.accent)} and the typeface ${labelOf(TYPOGRAPHY, lookNote.newer.typography)}.`}
                </p>
                <p>
                  Your choice is still here, and saving again puts it on your page.
                  <a href={resolve("/(app)/settings/appearance")} onclick={useNewer}>Use that version</a>
                </p>{/if}
            </Alert.Description></Alert.Root
          >{/if}
        {@render status(lookNote)}
      </form>
    </Card.Content>
    <Card.Footer><Button type="submit" form="look-form">Save your page's look</Button></Card.Footer>
  {:else}
    <Card.Content>
      <LoadProblem title="Your page's look couldn't be loaded" />
    </Card.Content>
  {/if}
</Card.Root>

<!-- Always on the page, so a screen reader hears the words change without focus moving there. -->
{#snippet status(note: Said, space = "")}
  <p
    role="status"
    tabindex="-1"
    class={note.saved ? space : "sr-only"}
    {@attach note.loaded && note.saved !== undefined ? focus : undefined}
  >
    {note.saved ?? ""}
  </p>
{/snippet}
