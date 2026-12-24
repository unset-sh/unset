<script lang="ts">
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import LoadProblem from "#lib/components/load-problem/load-problem.svelte";
  import SignInAgain from "#lib/components/sign-in-again/sign-in-again.svelte";
  import PageEditor from "#lib/page-editor/page-editor.svelte";
  import ProfileHeader from "#lib/profile/profile-header.svelte";
  import { profileTarget } from "#lib/page-editor/target.ts";
  import type { PageProps } from "./$types";
  import PublicPreview from "./public-preview.svelte";
  import { keepLoaded } from "./kept.ts";

  let { data, form }: PageProps = $props();

  // A read that fails after the editor opened keeps the editor and its drafts on the last page that loaded.
  const keep = keepLoaded<PageProps["data"]>();
  const shown = $derived(keep(data));
</script>

<svelte:head>
  <title>{data.name === "" ? "Your page" : data.asPublic ? `${data.name}, public view` : data.name} · unset</title>
</svelte:head>

{#if shown === null && data.profile === null}
  <LoadProblem title={data.asPublic ? "This view of your page couldn't be loaded" : "Your page couldn't be loaded"} />
  {#if data.asPublic && page.params.actor !== undefined}
    <p>
      <a data-role="text-link" href={resolve("/(app)/me/@[actor=actor]", { actor: page.params.actor })}
        >Back to editing</a
      >
    </p>
  {/if}
{:else if shown === null && "signInAgain" in data && data.signInAgain}
  <Alert.Root>
    <Alert.Title>Sign in again to edit your page</Alert.Title>
    <Alert.Description>
      <p>
        This sign-in does not let unset read the cards you keep from others, so your page can't be shown whole. Sign in
        again to edit it. Nothing was changed.
      </p>
      <div class="mt-2"><SignInAgain /></div>
    </Alert.Description>
  </Alert.Root>
{:else if shown === null}
  <LoadProblem title="Your page's cards couldn't be loaded" />
{:else}
  <!-- Whose page this is: a card draws only this member's own library images (library-image.ts). -->
  {@const owner = shown.profile.did}
  {@const profile = shown.profile}
  <!-- One editor for one member: another account's page never opens with this one's unsaved words. -->
  {#key owner}
    <PageEditor data={shown} {form} target={profileTarget(owner)}>
      {#snippet header()}
        {#if shown !== data}
          <Alert.Root role="status">
            <Alert.Description>Your page couldn't be refreshed just now. Your changes here are kept.</Alert.Description>
          </Alert.Root>
        {/if}
        {#if shown.pageLevel === null}
          <Alert.Root role="status">
            <Alert.Description>Who sees your page could not be read right now. Reload to try again.</Alert.Description>
          </Alert.Root>
        {/if}
        <ProfileHeader
          name={shown.name}
          handle={profile.handle}
          lastHandle={"lastHandle" in profile ? profile.lastHandle : undefined}
          did={profile.did}
          description={profile.description}
          avatar={profile.avatar}
          version={"cid" in profile ? profile.cid : undefined}
          editHref={shown.asPublic ? undefined : "/settings/profile"}
          editing={!shown.asPublic}
          ownPage
          origin={page.url.origin}
          shared={shown.pageLevel === "public"}
          viewingAs={shown.previewAs ?? undefined}
        />
      {/snippet}
      {#snippet preview()}
        <PublicPreview data={shown} {owner} />
      {/snippet}
      {#snippet publicLink()}
        <a data-role="text-link" href={resolve("/(app)/@[actor=actor]", { actor: owner })}
          >{page.url.host}/@{page.params.actor}</a
        >
      {/snippet}
    </PageEditor>
  {/key}
{/if}
