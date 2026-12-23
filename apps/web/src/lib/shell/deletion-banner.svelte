<!--
  Above every signed-in page while a deletion request is pending. It comes from the request itself, so nothing can
  dismiss it: it goes once the request is cancelled or the account is gone. The inbox notice can be dismissed.
-->
<script lang="ts">
  import { resolve } from "$app/paths";
  import type { DeletionRequest } from "#lib/server/accounts/index.ts";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";

  let { request }: { request: DeletionRequest } = $props();

  const from = $derived(
    new Intl.DateTimeFormat(undefined, {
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
    {request.begun ? "Deleting your account has begun" : "Someone asked to delete your account"}
  </Alert.Title>
  <Alert.Description>
    {#if request.begun}
      <p class="m-0">
        It stopped part-way, can no longer be cancelled and doesn't finish by itself.
        <a href={resolve("/(app)/settings/account")} class="underline">Finish it in Settings › Account</a>.
      </p>
    {:else}
      <p class="m-0">
        Your unset account can be deleted from <strong>{from}</strong>. If you didn't ask for this,
        <a href={resolve("/(app)/settings/account")} class="underline">cancel it in Settings › Account</a>.
      </p>
    {/if}
  </Alert.Description>
</Alert.Root>
