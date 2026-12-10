<script lang="ts">
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import LoadProblem from "#lib/components/load-problem/load-problem.svelte";
  import PageEditor from "#lib/components/page-editor/page-editor.svelte";
  import ProfileHeader from "#lib/components/profile/profile-header.svelte";
  import { profileTarget } from "#lib/page-editor/target.ts";
  import type { PageProps } from "./$types";
  import PublicPreview from "./public-preview.svelte";

  let { data, form }: PageProps = $props();
</script>

<svelte:head>
  <title>{data.name === "" ? "Your page" : data.asPublic ? `${data.name}, public view` : data.name} · Unset</title>
</svelte:head>

{#if data.profile === null}
  <LoadProblem title={data.asPublic ? "This view of your page couldn't be loaded" : "Your page couldn't be loaded"} />
  {#if data.asPublic && page.params.actor !== undefined}
    <p><a href={resolve("/(app)/me/@[actor=actor]", { actor: page.params.actor })}>Back to editing</a></p>
  {/if}
{:else if data.cards === null}
  <LoadProblem title="Your page's cards couldn't be loaded" />
{:else}
  <!-- Whose page this is: a card draws only this member's own library images (library-image.ts). -->
  {@const owner = data.profile.did}
  {@const profile = data.profile}
  <PageEditor data={{ ...data, cards: data.cards }} {form} target={profileTarget(owner)}>
    {#snippet header()}
      <ProfileHeader
        name={data.name}
        handle={profile.handle}
        did={profile.did}
        description={profile.description}
        avatar={profile.avatar}
        editHref={data.asPublic ? undefined : "/settings/profile"}
        editing={!data.asPublic}
        ownPage
        origin={page.url.origin}
        shared={data.pageLevel === "public"}
        viewingAs={data.previewAs ?? undefined}
      />
    {/snippet}
    {#snippet preview()}
      <PublicPreview {data} {owner} />
    {/snippet}
    {#snippet publicLink()}
      <a href={resolve("/(app)/@[actor=actor]", { actor: owner })}>{page.url.host}/@{page.params.actor}</a>
    {/snippet}
  </PageEditor>
{/if}
