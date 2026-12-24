<script lang="ts">
  import { asOpened } from "#lib/shell/opened-for.ts";
  import OfficialBadge from "#lib/profile/official-badge.svelte";
  import { settingsTitle } from "#lib/shell/settings.ts";
  import { pending } from "#lib/components/pending.ts";
  // Who sees the member's page, and whether search engines and AI search may show it: two forms, no script needed.
  // The level bounds every card's own; cards it makes private move to the member's personal space on their PDS.
  // Search and AI counts only while the page is public; otherwise its form is shown disabled.
  import AudienceFields from "#lib/components/privacy/audience-fields.svelte";
  import LoadProblem from "#lib/components/load-problem/load-problem.svelte";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import { NativeCheckbox } from "@unset-sh/ui/components/native-checkbox/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import { Label } from "@unset-sh/ui/components/ui/label/index.js";
  import * as NativeRadioGroup from "@unset-sh/ui/components/native-radio-group/index.js";
  import MemberAvatar from "#lib/components/avatar/member-avatar.svelte";
  import { LABELS } from "#lib/image-library/sensitive.ts";
  import { PICTURES_PUBLIC } from "#lib/page-editor/pictures-public.ts";
  import { PUT_BACK_TITLE } from "#lib/page-editor/put-back.ts";
  import { pageNotYet } from "#lib/page-editor/still-moving.ts";
  import { SEARCH_TEXT_LIMITS } from "#lib/profile/search-choices.ts";
  import type { Attachment } from "svelte/attachments";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const notYet = $derived(pageNotYet(data.visibility, data.moving, data.undecided));
  const savedNotYet = $derived(
    form && "saved" in form && form.saved ? pageNotYet(form.saved, form.finishing, form.undecided) : "",
  );
  const FRIEND_REQUESTS = [
    { value: "anyone", label: "Anyone" },
    { value: "followers", label: "People who follow you" },
    { value: "nobody", label: "Nobody" },
  ] as const;
  const FOLLOWER_COUNT = [
    { value: "public", label: "Everyone" },
    { value: "followers", label: "Followers" },
    { value: "friends", label: "Friends" },
    { value: "chosen", label: "Close friends" },
    { value: "only-me", label: "Only me" },
  ] as const;
  const EXTERNAL_CONTENT = [
    { value: "click", label: "Click to load", description: "Each time, you choose to show it." },
    { value: "always", label: "Always", description: "It shows at once." },
    { value: "never", label: "Never", description: "It never shows." },
  ] as const;
  const PICTURE_CHOICES = [
    { value: "blur", label: "Blur" },
    { value: "show", label: "Show" },
    { value: "hide", label: "Hide" },
  ] as const;
  const row =
    "flex min-h-12 cursor-pointer items-center gap-3 rounded-lg border px-4 py-3 has-checked:border-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring";
  const error = $derived(form && "error" in form ? (form.error ?? null) : data.error);
  const current = $derived(form && "saved" in form ? (form.saved ?? null) : data.visibility);
  const searchError = $derived(form && "searchError" in form ? (form.searchError ?? null) : data.searchError);
  const searchField = $derived(form && "searchField" in form ? (form.searchField ?? null) : null);
  const titleError = $derived(searchField === "title" ? searchError : null);
  const descriptionError = $derived(searchField === "description" ? searchError : null);
  /** The page's one `#result`: the search form's alert when that form was posted, else the audience form's. */
  const searchPosted = $derived(form !== null && form !== undefined && "searchError" in form);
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
  // A save reloads the page and leaves focus on the document, so focus moves to the result. Without script each
  // action ends in `#result`.
  const focus: Attachment<HTMLElement> = (node) => node.focus();
  const chosenError = $derived(form && "chosenError" in form && form.chosenError ? form.chosenError : null);
</script>

<svelte:head><title>{settingsTitle("/(app)/settings/privacy")}</title></svelte:head>

<div class="flex w-full flex-col gap-6">
  <Card.Root class="w-full" role="region" aria-labelledby="privacy-title">
    <Card.Header>
      <Card.Title><h2 id="privacy-title">Page audience</h2></Card.Title>
      <Card.Description>
        Your name, picture and description are always public. This choice is for your cards. A card can also have its
        own level from its menu in the editor; the stricter of the two wins.
      </Card.Description>
    </Card.Header>
    <Card.Content>
      {#if current !== null}
        <form
          {@attach pending}
          method="POST"
          autocomplete="off"
          action={asOpened("?/visibility#result")}
          id="privacy-form"
          class="grid gap-4"
        >
          <AudienceFields {current} lists={data.lists} listsError={data.listsError} />
          {#if data.reopened && !(form && "saved" in form)}
            <Alert.Root role="status">
              <Alert.Title>Save who can see your page again</Alert.Title>
              <Alert.Description>
                {#if data.putBack}
                  {PUT_BACK_TITLE}. Some things you had closed may be there again.
                {:else}
                  It was opened to more people outside unset, or a change here didn't finish.
                {/if} Until you save your choice, unset keeps to the one shown here.
              </Alert.Description>
            </Alert.Root>
          {/if}
          {#if notYet !== "" && !(form && "saved" in form)}<p role="status">{notYet}</p>{/if}
          {#if error !== null}<Alert.Root
              id={searchPosted ? undefined : "result"}
              variant="destructive"
              role="alert"
              tabindex={-1}
              {@attach form && "error" in form ? focus : null}
              ><Alert.Description>{error}</Alert.Description></Alert.Root
            >{/if}
          {#if form && "saved" in form && form.saved}<p id="result" role="status" tabindex="-1" {@attach focus}>
              {#if savedNotYet !== ""}
                {form.saved === "public" ? "Saved. " : ""}{savedNotYet}
              {:else if form.unmoved}
                Saved. {form.unmoved === 1 ? "One card is" : `${form.unmoved} cards are`} still being moved. If a card needs
                a choice from you, the editor asks you.
              {:else if form.late}
                Saved. Cards for followers, friends or close friends may take a little longer to reach them. You don't
                have to do anything.
              {:else}
                Saved.
              {/if}
              {#if form.picturesPublic}{PICTURES_PUBLIC}{/if}
            </p>{/if}
        </form>
      {:else if form && "error" in form && form.error}
        <!-- The choice was refused, and what is set could not be read after it. -->
        <Alert.Root id="result" variant="destructive" role="alert" tabindex={-1} {@attach focus}
          ><Alert.Description>{form.error}</Alert.Description></Alert.Root
        >
      {:else}
        <LoadProblem title="Who can see your page couldn't be loaded" />
      {/if}
    </Card.Content>
    <Card.Footer>
      {#if current !== null}<Button type="submit" form="privacy-form">Save who can see your page</Button>{/if}
    </Card.Footer>
  </Card.Root>

  <Card.Root class="w-full" role="region" aria-labelledby="chosen-title">
    <Card.Header>
      <Card.Title><h2 id="chosen-title">Close friends</h2></Card.Title>
      <Card.Description>
        People you pick yourself. They can see your close-friends cards, and everything you share with friends,
        followers or everyone.
      </Card.Description>
    </Card.Header>
    <Card.Content class="grid gap-4">
      {#if data.people === null}
        <LoadProblem title="Your close friends couldn't be loaded" />
      {:else}
        {#if data.people.length === 0}
          <p class="text-muted-foreground text-sm">Nobody yet.</p>
        {:else}
          <ul class="m-0 flex list-none flex-col gap-2 p-0">
            {#each data.people as person (person.did)}
              <li class="flex items-center gap-3">
                <MemberAvatar did={person.did} size={32} avatar={null} />
                <span class="min-w-0 flex-1 truncate"
                  >{person.name}<OfficialBadge did={person.did} />{#if person.handle && person.name !== person.handle}
                    <span class="text-muted-foreground"> @{person.handle}</span>{/if}</span
                >
                <form {@attach pending} method="POST" autocomplete="off" action={asOpened("?/removeChosen#result")}>
                  <input type="hidden" name="did" value={person.did} />
                  <Button type="submit" variant="ghost" size="sm" aria-label="Remove {person.name}">Remove</Button>
                </form>
              </li>
            {/each}
          </ul>
        {/if}
        <form
          {@attach pending}
          method="POST"
          autocomplete="off"
          action={asOpened("?/addChosen#result")}
          class="flex flex-wrap items-end gap-2"
        >
          <div class="grid min-w-0 flex-1 gap-1">
            <Label for="chosen-actor">Add someone by handle</Label>
            <Input
              id="chosen-actor"
              name="actor"
              autocomplete="off"
              placeholder="alex.bsky.social"
              required
              aria-invalid={chosenError ? true : undefined}
              aria-describedby={chosenError ? "chosen-error" : undefined}
            />
          </div>
          <Button type="submit">Add</Button>
        </form>
      {/if}
      {#if form && "chosenError" in form && form.chosenError}
        <Alert.Root id="result" variant="destructive" role="alert" tabindex={-1} {@attach focus}
          ><Alert.Description>{form.chosenError}</Alert.Description></Alert.Root
        >
      {/if}
      {#if form && "chosenSaved" in form && form.chosenSaved}<p id="result" role="status" tabindex="-1" {@attach focus}>
          {form.chosenWaiting ? "They can't see it any more. We're still telling your data server." : "Saved."}
        </p>{/if}
    </Card.Content>
  </Card.Root>

  <Card.Root class="w-full" role="region" aria-labelledby="connections-title">
    <Card.Header>
      <Card.Title><h2 id="connections-title">Friend requests and follower count</h2></Card.Title>
    </Card.Header>
    <Card.Content>
      {#if data.connections === null}
        <LoadProblem title="Your connection choices couldn't be loaded" />
      {:else}
        <form
          {@attach pending}
          method="POST"
          autocomplete="off"
          action={asOpened("?/connections#result")}
          id="connections-form"
          class="grid gap-6"
        >
          <input type="hidden" name="friendRequestsWas" value={data.connections.friendRequests} />
          <input type="hidden" name="followerCountWas" value={data.connections.followerCount} />
          <fieldset class="m-0 grid gap-3 border-0 p-0">
            <legend class="mb-3 text-sm font-medium">Who can send you friend requests</legend>
            <NativeRadioGroup.Root name="friendRequests" value={data.connections.friendRequests} class="grid gap-3">
              {#each FRIEND_REQUESTS as choice (choice.value)}
                <label class={row}>
                  <NativeRadioGroup.Item value={choice.value} />
                  <span class="font-medium">{choice.label}</span>
                </label>
              {/each}
            </NativeRadioGroup.Root>
          </fieldset>
          <fieldset class="m-0 grid gap-3 border-0 p-0">
            <legend class="mb-3 text-sm font-medium">Who can see how many followers you have</legend>
            <NativeRadioGroup.Root name="followerCount" value={data.connections.followerCount} class="grid gap-3">
              {#each FOLLOWER_COUNT as choice (choice.value)}
                <label class={row}>
                  <NativeRadioGroup.Item value={choice.value} />
                  <span class="font-medium">{choice.label}</span>
                </label>
              {/each}
            </NativeRadioGroup.Root>
          </fieldset>
          {#if form && "connectionsError" in form && form.connectionsError}
            <Alert.Root id="result" variant="destructive" role="alert" tabindex={-1} {@attach focus}
              ><Alert.Description>{form.connectionsError}</Alert.Description></Alert.Root
            >
          {/if}
          {#if form && "connectionsSaved" in form && form.connectionsSaved}<p
              id="result"
              role="status"
              tabindex="-1"
              {@attach focus}
            >
              Saved.
            </p>{/if}
        </form>
      {/if}
    </Card.Content>
    {#if data.connections !== null}
      <Card.Footer
        ><Button type="submit" form="connections-form">Save friend request and follower choices</Button></Card.Footer
      >
    {/if}
  </Card.Root>

  <Card.Root class="w-full" role="region" aria-labelledby="external-title">
    <Card.Header>
      <Card.Title><h2 id="external-title">Content from other sites</h2></Card.Title>
      <Card.Description
        >unset loads what it serves itself as usual. Content another site serves, such as a video in a card, tells that
        site your address and that you saw it. Search pictures always come through unset, so their sites never see you.</Card.Description
      >
    </Card.Header>
    <Card.Content>
      {#if data.externalContent === null}
        <LoadProblem title="Your outside content choice couldn't be loaded" />
      {:else}
        <form
          {@attach pending}
          method="POST"
          autocomplete="off"
          action={asOpened("?/external#result")}
          id="external-form"
          class="grid gap-6"
        >
          <input type="hidden" name="externalContentWas" value={data.externalContent} />
          <fieldset class="m-0 grid gap-3 border-0 p-0">
            <legend class="mb-3 text-sm font-medium">Load content from other sites</legend>
            <NativeRadioGroup.Root name="externalContent" value={data.externalContent} class="grid gap-3">
              {#each EXTERNAL_CONTENT as choice (choice.value)}
                <label class={row}>
                  <NativeRadioGroup.Item value={choice.value} />
                  <span class="grid gap-0.5"
                    ><span class="font-medium">{choice.label}</span><span class="text-muted-foreground text-sm"
                      >{choice.description}</span
                    ></span
                  >
                </label>
              {/each}
            </NativeRadioGroup.Root>
          </fieldset>
          {#if form && "externalError" in form && form.externalError}
            <Alert.Root id="result" variant="destructive" role="alert" tabindex={-1} {@attach focus}
              ><Alert.Description>{form.externalError}</Alert.Description></Alert.Root
            >
          {/if}
          {#if form && "externalSaved" in form && form.externalSaved}<p
              id="result"
              role="status"
              tabindex="-1"
              {@attach focus}
            >
              Saved.
            </p>{/if}
        </form>
      {/if}
    </Card.Content>
    {#if data.externalContent !== null}
      <Card.Footer><Button type="submit" form="external-form">Save content from other sites</Button></Card.Footer>
    {/if}
  </Card.Root>

  <Card.Root class="w-full" role="region" aria-labelledby="pictures-title">
    <Card.Header>
      <Card.Title><h2 id="pictures-title">Sensitive pictures</h2></Card.Title>
      <Card.Description
        >Pictures marked as one of these are blurred until you choose to see them. Choose what you see for each.</Card.Description
      >
    </Card.Header>
    <Card.Content>
      {#if data.sensitivePictures === null}
        <p role="status" class="text-muted-foreground text-sm">{data.listsError}</p>
      {:else}
        <form
          {@attach pending}
          method="POST"
          autocomplete="off"
          action={asOpened("?/pictures#result")}
          id="pictures-form"
          class="grid gap-6"
        >
          {#each LABELS as kind (kind.key)}
            <input type="hidden" name="{kind.key}Was" value={data.sensitivePictures[kind.key]} />
            <fieldset class="m-0 grid gap-3 border-0 p-0">
              <legend class="mb-3 text-sm font-medium">{kind.name}</legend>
              <NativeRadioGroup.Root
                name={kind.key}
                value={data.sensitivePictures[kind.key]}
                class="flex flex-wrap gap-x-6 gap-y-3"
              >
                {#each PICTURE_CHOICES as choice (choice.value)}
                  <label class="flex min-h-6 items-center gap-2">
                    <NativeRadioGroup.Item value={choice.value} />
                    <span>{choice.label}</span>
                  </label>
                {/each}
              </NativeRadioGroup.Root>
            </fieldset>
          {/each}
          {#if form && "picturesError" in form && form.picturesError}
            <Alert.Root id="result" variant="destructive" role="alert" tabindex={-1} {@attach focus}
              ><Alert.Description>{form.picturesError}</Alert.Description></Alert.Root
            >
          {/if}
          {#if form && "picturesSaved" in form && form.picturesSaved}<p
              id="result"
              role="status"
              tabindex="-1"
              {@attach focus}
            >
              Saved.
            </p>{/if}
        </form>
      {/if}
    </Card.Content>
    {#if data.sensitivePictures !== null}
      <Card.Footer><Button type="submit" form="pictures-form">Save sensitive pictures</Button></Card.Footer>
    {/if}
  </Card.Root>

  <Card.Root class="w-full" role="region" aria-labelledby="search-title">
    <Card.Header>
      <Card.Title><h2 id="search-title">Discovery through search and AI</h2></Card.Title>
      <Card.Description>
        Whether search engines and AI search may show your page. Both are off until you turn them on. AI training is
        refused on all of unset, for everyone.
      </Card.Description>
    </Card.Header>
    <Card.Content>
      {#if choices !== null}
        {#if !searchOpen}
          <p id="search-closed" class="mb-4">
            These apply only while your page is shown to everyone. A page for any narrower audience is never listed.
            Your choices are kept for when it is public again.
          </p>
        {:else if !data.siteListed}
          <p id="search-closed" class="mb-4">
            unset is not listed in search yet, so these do nothing for now. Your choices are kept for when it is.
          </p>
        {/if}
        <form {@attach pending} method="POST" autocomplete="off" action={asOpened("?/search#result")} id="search-form">
          <fieldset disabled={!searchOpen} aria-describedby={searchOpen ? "search-limits" : "search-closed"}>
            <Field.Group>
              <Field.Field orientation="horizontal">
                <NativeCheckbox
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
                <NativeCheckbox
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
              <details class="rounded-md border p-4" open={titleError !== null || descriptionError !== null}>
                <summary class="cursor-pointer text-sm font-medium">Custom search title and description</summary>
                <p class="mt-2 text-sm text-muted-foreground">
                  Optional. Leave these empty to use your page name and description.
                </p>
                <Field.Group class="mt-4">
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
                      Up to {SEARCH_TEXT_LIMITS.title} characters, one line. Empty uses your name. Shown only once you turn
                      on search engines or AI search.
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
                      aria-describedby={descriptionError !== null
                        ? "search-description-error"
                        : "search-description-hint"}
                    />
                    <Field.Description id="search-description-hint">
                      Up to {SEARCH_TEXT_LIMITS.description} characters, one line. Empty uses your description.
                    </Field.Description>
                    {#if descriptionError !== null}<Field.Error id="search-description-error"
                        >{descriptionError}</Field.Error
                      >{/if}
                  </Field.Field>
                </Field.Group>
              </details>
            </Field.Group>
          </fieldset>
          <div id="search-limits" class="mt-6 flex flex-col gap-2 text-sm text-muted-foreground">
            <h3 class="font-medium text-foreground">What these choices mean</h3>
            <ul class="flex list-disc flex-col gap-2 pl-5">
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
          {#if searchFormError !== null}<Alert.Root
              id={searchPosted || error === null ? "result" : undefined}
              variant="destructive"
              class="mt-4"
              tabindex={-1}
              {@attach focus}><Alert.Description>{searchFormError}</Alert.Description></Alert.Root
            >{/if}
          {#if form && "searchSaved" in form && form.searchSaved}<p
              id="result"
              role="status"
              class="mt-4"
              tabindex="-1"
              {@attach focus}
            >
              Saved.
            </p>{/if}
        </form>
      {:else}
        <LoadProblem title="Your search and AI choices couldn't be loaded" />
      {/if}
    </Card.Content>
    <Card.Footer>
      {#if choices !== null && searchOpen}<Button type="submit" form="search-form">Save discovery preferences</Button
        >{/if}
    </Card.Footer>
  </Card.Root>
</div>
