<script lang="ts">
  // Who sees the member's page, and whether search engines and AI search may show it, with no script: two forms, each
  // posting to its own action. The level bounds every card's own (a card's menu, "Who sees this"); cards it makes
  // private move into the member's personal space on their PDS. The name, avatar and description stay public on the
  // network, and the page says so. Search and AI counts only while the page is public; otherwise its form is shown
  // disabled, with the stored choices kept. The honest limits are Undefined6799/unset ADR 0062's (Decision 9).
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import { SEARCH_TEXT_LIMITS } from "#lib/profile/search-choices.ts";
  import type { Attachment } from "svelte/attachments";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const error = $derived(form && "error" in form ? (form.error ?? null) : data.error);
  const current = $derived(form && "saved" in form ? (form.saved ?? null) : data.visibility);
  const searchError = $derived(form && "searchError" in form ? (form.searchError ?? null) : data.searchError);
  const searchField = $derived(form && "searchField" in form ? (form.searchField ?? null) : null);
  const titleError = $derived(searchField === "title" ? searchError : null);
  const descriptionError = $derived(searchField === "description" ? searchError : null);
  const searchFormError = $derived(searchField === null ? searchError : null);
  /** What the search form shows: the texts a refused save sent, else what was saved or stored. */
  const choices = $derived.by(() => {
    if (form && "searchValues" in form && form.searchValues) return form.searchValues;
    const stored = form && "searchSaved" in form ? form.searchSaved : data.search;
    if (stored === null || stored === undefined) return null;
    return {
      searchEngines: stored.searchEngines,
      aiSearch: stored.aiSearch,
      title: stored.title ?? "",
      description: stored.description ?? "",
    };
  });
  // Search and AI applies to a public page only; the form waits, disabled, while the page is not.
  const searchOpen = $derived(current === "public");
  // A save reloads the page, which leaves focus on the document. Put it on what the save produced
  // (Svelte attachments, svelte.dev/docs/svelte/@attach).
  const focus: Attachment<HTMLElement> = (node) => node.focus();

  const CHOICES = [
    { value: "public", label: "Everyone", hint: "Anyone can see your page on unset.sh, signed in or not." },
    {
      value: "signed-in",
      label: "Signed-in members",
      hint: "Only people signed in to unset.sh see your cards. Your cards move into your private space.",
    },
    {
      value: "owner-only",
      label: "Only you",
      hint: "Nobody else sees your cards. Your cards move into your private space.",
    },
  ] as const;
</script>

<svelte:head><title>Privacy · Unset</title></svelte:head>

<div class="flex w-full flex-col gap-6">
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
        <form method="POST" action="?/visibility" id="privacy-form">
          <Field.Set>
            <Field.Legend>Show my page to</Field.Legend>
            <Field.Group>
              {#each CHOICES as choice (choice.value)}
                <Field.Field orientation="horizontal">
                  <input
                    type="radio"
                    id={`visibility-${choice.value}`}
                    name="visibility"
                    value={choice.value}
                    checked={current === choice.value}
                    aria-describedby={`visibility-${choice.value}-hint`}
                  />
                  <Field.Content>
                    <Field.Label for={`visibility-${choice.value}`}>
                      {choice.label}
                    </Field.Label>
                    <Field.Description id={`visibility-${choice.value}-hint`}>{choice.hint}</Field.Description>
                  </Field.Content>
                </Field.Field>
              {/each}
            </Field.Group>
          </Field.Set>
          {#if error !== null}<Alert.Root variant="destructive" class="mt-4"
              ><Alert.Description>{error}</Alert.Description></Alert.Root
            >{/if}
          {#if form && "saved" in form && form.saved}<p role="status" class="mt-4">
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

  <Card.Root class="w-full" role="region" aria-labelledby="search-title">
    <Card.Header>
      <Card.Title><h2 id="search-title">Search and AI</h2></Card.Title>
      <Card.Description>
        Whether search engines and AI search may show your page. Both are off until you turn them on. AI training is
        refused on all of unset.sh, for everyone.
      </Card.Description>
    </Card.Header>
    <Card.Content>
      {#if choices !== null}
        {#if !searchOpen}
          <p id="search-closed" class="mb-4">
            These apply only while your page is shown to everyone. A page for signed-in members or only you is never
            listed. Your choices are kept for when it is public again.
          </p>
        {:else if !data.siteListed}
          <p id="search-closed" class="mb-4">
            unset.sh is not listed in search yet, so these do nothing for now. Your choices are kept for when it is.
          </p>
        {/if}
        <form method="POST" action="?/search" id="search-form">
          <fieldset disabled={!searchOpen} aria-describedby={searchOpen ? "search-limits" : "search-closed"}>
            <Field.Group>
              <Field.Field orientation="horizontal">
                <input
                  type="checkbox"
                  id="searchEngines"
                  name="searchEngines"
                  checked={choices.searchEngines}
                  aria-describedby="searchEngines-hint"
                />
                <Field.Content>
                  <Field.Label for="searchEngines">Search engines may list my page</Field.Label>
                  <Field.Description id="searchEngines-hint">
                    Your page stops saying “noindex” and joins the site map, so Google, Bing and others can show it in
                    their results.
                  </Field.Description>
                </Field.Content>
              </Field.Field>
              <Field.Field orientation="horizontal">
                <input
                  type="checkbox"
                  id="aiSearch"
                  name="aiSearch"
                  checked={choices.aiSearch}
                  aria-describedby="aiSearch-hint"
                />
                <Field.Content>
                  <Field.Label for="aiSearch">AI search may show my page</Field.Label>
                  <Field.Description id="aiSearch-hint">
                    The search crawlers of ChatGPT, Perplexity, Claude, Meta AI and Amazon may read your page and show
                    it in their answers. Their training crawlers stay refused.
                  </Field.Description>
                </Field.Content>
              </Field.Field>
              <Field.Field data-invalid={titleError !== null ? true : undefined}>
                <Field.Label for="search-title-input">Search title (optional)</Field.Label>
                <Input
                  id="search-title-input"
                  name="title"
                  type="text"
                  value={choices.title}
                  {@attach titleError !== null ? focus : undefined}
                  aria-invalid={titleError !== null ? true : undefined}
                  aria-describedby={titleError !== null ? "search-title-error" : "search-title-hint"}
                />
                <Field.Description id="search-title-hint">
                  Up to {SEARCH_TEXT_LIMITS.title} characters, one line. Empty uses your name. Shown only once you turn on
                  search engines or AI search.
                </Field.Description>
                {#if titleError !== null}<Field.Error id="search-title-error">{titleError}</Field.Error>{/if}
              </Field.Field>
              <Field.Field data-invalid={descriptionError !== null ? true : undefined}>
                <Field.Label for="search-description-input">Search description (optional)</Field.Label>
                <Input
                  id="search-description-input"
                  name="description"
                  type="text"
                  value={choices.description}
                  {@attach descriptionError !== null ? focus : undefined}
                  aria-invalid={descriptionError !== null ? true : undefined}
                  aria-describedby={descriptionError !== null ? "search-description-error" : "search-description-hint"}
                />
                <Field.Description id="search-description-hint">
                  Up to {SEARCH_TEXT_LIMITS.description} characters, one line. Empty uses your description.
                </Field.Description>
                {#if descriptionError !== null}<Field.Error id="search-description-error"
                    >{descriptionError}</Field.Error
                  >{/if}
              </Field.Field>
            </Field.Group>
          </fieldset>
          <div id="search-limits" class="mt-6 text-sm">
            <h3 class="font-medium">What this can and cannot do</h3>
            <ul class="mt-2 list-disc space-y-1 pl-5">
              <li>
                These are requests. Search engines and AI services that follow the rules honour them; others may not.
              </li>
              <li>A change takes hours to days to show in search results and AI answers.</li>
              <li>A link someone pastes into an AI tool is fetched anyway, whatever you choose here.</li>
              <li>
                The list we give crawlers (robots.txt) is public, so turning on AI search lists your page’s address
                there.
              </li>
            </ul>
          </div>
          {#if searchFormError !== null}<Alert.Root variant="destructive" class="mt-4" tabindex={-1} {@attach focus}
              ><Alert.Description>{searchFormError}</Alert.Description></Alert.Root
            >{/if}
          {#if form && "searchSaved" in form && form.searchSaved}<p
              role="status"
              class="mt-4"
              tabindex="-1"
              {@attach focus}
            >
              Saved.
            </p>{/if}
        </form>
      {:else if searchError !== null}
        <Alert.Root variant="destructive"><Alert.Description>{searchError}</Alert.Description></Alert.Root>
      {/if}
    </Card.Content>
    <Card.Footer>
      {#if choices !== null && searchOpen}<Button type="submit" form="search-form">Save</Button>{/if}
    </Card.Footer>
  </Card.Root>
</div>
