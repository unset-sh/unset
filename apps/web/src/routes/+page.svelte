<script lang="ts">
  import MemberWelcome from "./member-welcome.svelte";
  import VisitorWelcome from "./visitor-welcome.svelte";
  import type { PageProps } from "./$types";

  let props: PageProps = $props();
</script>

{#if props.data.signedIn}<MemberWelcome {...props} />{:else}<VisitorWelcome />{/if}
