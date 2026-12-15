<!--
  The notice that a partner started a lost-everything recovery key reset recently. It is not a message and blocks
  nothing. Before a new chat's first message it shows without a button; in a conversation it offers "I've reviewed this".
-->
<script lang="ts">
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import type { Partner } from "../../../domain/conversations.ts";
  import PersonName from "./person-name.svelte";

  let {
    names,
    chatId,
    at,
    onReviewed,
  }: {
    names: (chatId: string) => Promise<Partner | null>;
    chatId: string;
    at: number;
    onReviewed?: () => void;
  } = $props();
</script>

<Alert.Root role="region" aria-label="Recovery key changed">
  <Icon name="private" size={16} />
  <Alert.Title>
    <PersonName {names} {chatId} /> reset their recovery key on
    {new Date(at).toLocaleDateString("en", { dateStyle: "medium" })}.
  </Alert.Title>
  <Alert.Description>
    <p>
      It may not be them. Someone else could be using their account. Before you share anything private, check with them
      another way, like a call or in person.
    </p>
    {#if onReviewed !== undefined}<Button variant="outline" size="sm" onclick={onReviewed}>I've reviewed this</Button
      >{/if}
  </Alert.Description>
</Alert.Root>
