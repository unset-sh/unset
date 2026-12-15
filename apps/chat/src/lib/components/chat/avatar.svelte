<!--
  A chat partner's 40px avatar: the initials of their public name (person-name.svelte asks for it the same way).
  Decorative: the name beside it is what assistive technology reads.
  shortcut: initials span, replace with ui Avatar when brand ships it
-->
<script lang="ts">
  import { initials, type Partner } from "../../../domain/conversations.ts";

  let { names, chatId }: { names: (chatId: string) => Promise<Partner | null>; chatId: string } = $props();
</script>

<span
  aria-hidden="true"
  class="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-base font-medium text-muted-foreground"
>
  {#await names(chatId) then partner}{initials(partner?.name ?? "unset member")}{/await}
</span>
