<!--
  The unset.sh logo as a link home, for the pages outside the app shell (sign-in, legal), drawn like the shell's
  top bar (shell/top-bar.svelte) so every page names the site the same way.
-->
<script lang="ts">
  import { resolve } from "$app/paths";
  import Logo from "#lib/components/logo.svelte";

  let { class: className = "" }: { class?: string } = $props();
</script>

<a href={resolve("/")} class="inline-flex min-h-11 min-w-11 items-center justify-center sm:justify-start {className}"
  ><Logo /></a
>
