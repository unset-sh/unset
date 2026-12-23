<!--
  After a profile save refused because the profile changed somewhere else: what it says now, and the way to take that
  instead of what was written here. Saving again replaces it.
-->
<script lang="ts">
  let {
    profile,
    href,
    onuse,
  }: {
    profile: { readonly displayName?: string | undefined; readonly description?: string | undefined };
    /** The page itself, loaded again. */
    href: string;
    onuse?: () => void;
  } = $props();
</script>

<p>
  {profile.displayName === undefined ? "It now has no display name" : `It now has the name ${profile.displayName}`}
  {profile.description === undefined ? "and no description." : "and this description:"}
</p>
{#if profile.description !== undefined}<p class="whitespace-pre-wrap">{profile.description}</p>{/if}
<p>
  What you wrote is still here, and saving again puts it on your profile.
  <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved by the page that gives it -->
  <a {href} data-sveltekit-reload onclick={() => onuse?.()}>Use that version</a>
</p>
