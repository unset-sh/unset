<!--
  Above every signed-in page while a deletion request is pending, or a deletion has begun and is not over. It comes from
  those themselves, so nothing can dismiss it: it goes once the request is cancelled or the account is gone. The inbox notice can be dismissed.
-->
<script lang="ts">
  import { resolve } from "$app/paths";
  import type { DeletionState } from "#lib/server/accounts/index.ts";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";

  let { request, begun }: Pick<DeletionState, "request" | "begun"> = $props();

  const from = $derived(
    request === null
      ? null
      : new Intl.DateTimeFormat(undefined, {
          year: "numeric",
          month: "long",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
          timeZoneName: "short",
        }).format(new Date(request.deletableFrom)),
  );
</script>

<Alert.Root variant="destructive" role="region" aria-labelledby="deletion-banner-title" class="mb-6">
  <Icon name="warning" size={16} />
  <Alert.Title id="deletion-banner-title">
    {begun !== null ? "Deleting your account has begun" : "Someone asked to delete your account"}
  </Alert.Title>
  <Alert.Description>
    {#if begun !== null}
      <p class="m-0">
        It stopped part-way and can't be cancelled. Your unset account is still active, and only you can finish it.
        <a href={resolve("/(app)/settings/account")} class="underline">Finish it in Settings › Account</a>.
      </p>
    {/if}
    {#if from !== null}
      <p class="m-0">
        Your unset account can be deleted from <strong>{from}</strong>. If you didn't ask for this,
        <a href={resolve("/(app)/settings/account")} class="underline">cancel it in Settings › Account</a>.
      </p>
    {/if}
  </Alert.Description>
</Alert.Root>
