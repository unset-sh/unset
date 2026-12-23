<!--
  Why a picture was not added (#lib/image-library/upload.ts), under what tried to add it, in the gallery's Field.Error. A
  sign-in that ended says so with a link to sign in again, and a grant that ended with one to reconnect; anything else
  says what to do in the catalog's words.
-->
<script lang="ts">
  import { resolve } from "$app/paths";
  import type { Uploaded } from "#lib/image-library/upload.ts";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";

  let {
    id,
    failure,
  }: { id?: string; failure: Pick<Extract<Uploaded, { ok: false }>, "message" | "signIn" | "reconnect"> } = $props();
</script>

<Field.Error {id}>
  {#if failure.signIn}
    That sign-in ended. <a class="underline" href={resolve("/login")}>Sign in</a> again, then add the picture.
  {:else if failure.reconnect}
    unset is no longer connected to your account's server.
    <a class="underline" href={resolve("/login/reconnect")}>Reconnect</a>, then add the picture.
  {:else}
    {failure.message}
  {/if}
</Field.Error>
