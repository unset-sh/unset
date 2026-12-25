<script lang="ts">
  // One plain form: for each sender, whether its notifications show and whether they count on the bell. Works with no
  // script; with script the save stays on the page. Security is always on and drawn locked. A list too long for one form
  // comes in parts, and a save is of the part it is under.
  import { asOpened } from "#lib/shell/opened-for.ts";
  import { enhance } from "$app/forms";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { NativeCheckbox } from "@unset-sh/ui/components/native-checkbox/index.js";
  import { focus, keepFocus } from "#lib/components/keep-focus.ts";
  import LeaveUnsaved from "#lib/components/confirm/leave-unsaved.svelte";
  import SignInAgain from "#lib/components/sign-in-again/sign-in-again.svelte";
  import { pending } from "#lib/components/pending.ts";
  import { changesOf, wasOf } from "#lib/notifications/settings-form.ts";
  import type { NotificationSource } from "#lib/server/accounts/index.ts";
  import { settingsTitle } from "#lib/shell/settings.ts";
  import { signOut } from "#lib/shell/unsaved.ts";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();

  const CORE: Record<string, { label: string; hint: string }> = {
    security: {
      label: "Security",
      hint: "New sign-ins and changes to your Messages key. These stay on so you always hear about them.",
    },
    people: { label: "People", hint: "Follows and friend requests." },
  };

  const sources = $derived(form && "sources" in form && form.sources ? form.sources : data.sources);
  const part = $derived(form && "part" in form && form.part !== undefined ? form.part : data.part);
  const core = $derived(
    (sources ?? []).filter(
      (source) => source.plugin === undefined && source.community === undefined && source.source !== "communities",
    ),
  );
  const communities = $derived(
    (sources ?? []).filter((source) => source.community !== undefined || source.source === "communities"),
  );
  /** Their server did not answer, so these are the choices as last read. */
  const old = $derived(form && "old" in form ? form.old === true : data.old);
  const unsaved = $derived((sources ?? []).some((source) => source.saving === true));
  const plugins = $derived((sources ?? []).filter((source) => source.plugin !== undefined));
  const error = $derived(form && "error" in form ? form.error : null);
  const saved = $derived(form && "saved" in form && form.saved === true);
  const signInAgain = $derived(data.signInAgain || (form !== null && "signInAgain" in form && form.signInAgain));
  const partQuery = (at: string | null) => (at === null ? "" : `?at=${encodeURIComponent(at)}`);
  const partHref = (at: string) => resolve("/(app)/settings/notifications") + partQuery(at);
  // The address as it is, also when `at` names no sender here: a save that lands on another one is a visit to that, which
  // forgets the answer (SvelteKit client.js `is_current_location`).
  const at = $derived(page.url.searchParams.get("at"));
  const saveAction = $derived(`?/save${at === null ? "" : `&at=${encodeURIComponent(at)}`}#result`);

  let settingsForm = $state<HTMLFormElement>();
  /** Another part is another page, so what is ticked in this one and not saved would be lost on the way. */
  const unsavedPart = () =>
    part !== null &&
    settingsForm !== undefined &&
    !signOut.leaving &&
    changesOf(new FormData(settingsForm))?.length !== 0;
  const idOf = (source: NotificationSource) => source.source.replace(":", "-");
</script>

<svelte:head><title>{settingsTitle("/(app)/settings/notifications")}</title></svelte:head>

<LeaveUnsaved unsaved={unsavedPart} />

{#snippet row(source: NotificationSource, label: string, hint: string)}
  {@const id = idOf(source)}
  <li {id} class="flex scroll-mt-20 flex-col gap-3 border-b py-4 last:border-b-0">
    <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <h3 id="{id}-name" class="font-medium">{label}</h3>
      {#if source.plugin}
        <a
          href="{resolve('/(app)/settings/plugins')}#plugin-{source.plugin.name}"
          class="inline-flex min-h-11 items-center text-sm underline underline-offset-4"
          aria-describedby="{id}-name">Permissions</a
        >
      {/if}
    </div>
    <p id="{id}-hint" class="text-sm text-muted-foreground">{hint}</p>
    {#if source.locked}
      <p class="text-sm">Always shown and counted.</p>
    {:else}
      <input type="hidden" name="source" value={source.source} />
      <input type="hidden" name="was:{source.source}" value={wasOf(source)} />
      <Field.Group class="flex flex-row flex-wrap gap-x-8 gap-y-3">
        <Field.Field orientation="horizontal" class="w-auto">
          <NativeCheckbox
            id="{id}-show"
            name="show:{source.source}"
            checked={source.show}
            aria-describedby="{id}-name"
          />
          <Field.Label for="{id}-show">Show</Field.Label>
        </Field.Field>
        <Field.Field orientation="horizontal" class="w-auto">
          <NativeCheckbox
            id="{id}-badge"
            name="badge:{source.source}"
            checked={source.badge}
            aria-describedby="{id}-name"
          />
          <Field.Label for="{id}-badge">Count on the bell</Field.Label>
        </Field.Field>
        {#if source.chosen}
          <Field.Field orientation="horizontal" class="w-auto">
            <NativeCheckbox id="{id}-reset" name="reset:{source.source}" aria-describedby="{id}-name" />
            <Field.Label for="{id}-reset"
              >{source.community ? "Follow All communities again" : "Back to the default"}</Field.Label
            >
          </Field.Field>
        {/if}
      </Field.Group>
      {#if source.saving}
        <p class="text-sm">Hidden here. Your account's server hasn't saved this yet.</p>
      {/if}
    {/if}
  </li>
{/snippet}

{#if sources === null}
  <Alert.Root variant="destructive">
    <Alert.Title>Your notification settings couldn't be loaded</Alert.Title>
    <Alert.Description>
      <p>{data.error ?? "Nothing was changed. Try again in a moment."}</p>
      {#if !signInAgain}
        <a href="{resolve('/(app)/settings/notifications')}{partQuery(at)}" class="underline underline-offset-4"
          >Try again</a
        >
      {/if}
    </Alert.Description>
  </Alert.Root>
{:else}
  <form
    bind:this={settingsForm}
    {@attach pending}
    method="POST"
    autocomplete="off"
    action={asOpened(saveAction)}
    use:enhance={keepFocus}
    class="flex flex-col gap-6"
  >
    {#if old}
      <Alert.Root role="status">
        <Alert.Title>Your account's server isn't answering</Alert.Title>
        <Alert.Description>
          These are your choices as we last read them. You can still hide a sender; other changes need your server.
        </Alert.Description>
      </Alert.Root>
    {/if}
    {#if part !== null}
      <p>
        Showing {part.from} to {part.to} of {part.total} senders. Save covers the ones on this page; save them before you
        open another page.
      </p>
    {/if}
    {#if core.length > 0}
      <Card.Root role="region" aria-labelledby="core-title">
        <Card.Header>
          <Card.Title><h2 id="core-title">From unset</h2></Card.Title>
          <Card.Description>
            A sender you hide is never told. What it sends while hidden is not kept; what it sent before comes back when
            you show it again.
          </Card.Description>
        </Card.Header>
        <Card.Content>
          <ul class="m-0 list-none p-0">
            {#each core as source (source.source)}
              {@const words = CORE[source.source] ?? { label: source.source, hint: "" }}
              {@render row(source, words.label, words.hint)}
            {/each}
          </ul>
        </Card.Content>
      </Card.Root>
    {/if}

    {#if communities.length > 0}
      <Card.Root role="region" aria-labelledby="communities-title">
        <Card.Header>
          <Card.Title><h2 id="communities-title">Communities</h2></Card.Title>
          <Card.Description>
            Requests to join a community you run, and being let into one. A community you change here keeps its own
            choice; the rest follow "All communities". Requests still show in the community's Activity.
          </Card.Description>
        </Card.Header>
        <Card.Content>
          <ul class="m-0 list-none p-0">
            {#each communities as source (source.source)}
              {#if source.community === undefined}
                {@render row(source, "All communities", "Every community you're in that has no choice of its own.")}
              {:else}
                {@render row(
                  source,
                  source.community.displayName ?? source.community.handle,
                  `Notices from @${source.community.handle}.`,
                )}
              {/if}
            {/each}
          </ul>
        </Card.Content>
      </Card.Root>
    {/if}

    <!-- They come last, so one page has all there are, or says that there are none. -->
    {#if plugins.length > 0 || part === null || part.next === null}
      <Card.Root role="region" aria-labelledby="plugins-title">
        <Card.Header>
          <Card.Title><h2 id="plugins-title">Plugins</h2></Card.Title>
          <Card.Description>
            Plugins you allowed to send you notifications. Hiding one here keeps its permission; to take the permission
            away, open its permissions.
          </Card.Description>
        </Card.Header>
        <Card.Content>
          {#if plugins.length === 0}
            <p class="text-sm text-muted-foreground">No plugin may send you notifications.</p>
          {:else}
            <ul class="m-0 list-none p-0">
              {#each plugins as source (source.source)}
                {@render row(source, source.plugin?.title ?? source.source, "Notices from this plugin.")}
              {/each}
            </ul>
          {/if}
        </Card.Content>
      </Card.Root>
    {/if}

    <div class="flex flex-col gap-3">
      <Button type="submit" class="w-fit">Save notification settings</Button>
      {#if error}
        <Alert.Root id="result" variant="destructive" tabindex={-1} {@attach focus}>
          <Alert.Description>{error}</Alert.Description>
        </Alert.Root>
      {:else if saved}
        <p id="result" role="status" tabindex="-1" {@attach focus}>
          {unsaved ? "Hidden here. We'll save it to your account when your server answers." : "Saved."}
        </p>
      {/if}
    </div>
  </form>
  {#if part !== null}
    <nav aria-label="Pages of senders" class="mt-6 flex flex-wrap items-center gap-3">
      {#if part.previous !== null}
        <Button href={partHref(part.previous)} variant="outline" rel="prev">Previous page</Button>
      {/if}
      {#if part.next !== null}
        <Button href={partHref(part.next)} variant="outline" rel="next">Next page</Button>
      {/if}
    </nav>
  {/if}
{/if}
{#if signInAgain}
  <SignInAgain />
{/if}
