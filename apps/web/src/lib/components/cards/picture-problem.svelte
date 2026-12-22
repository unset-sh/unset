<!--
  Why a picture was not added (#lib/image-library/upload.ts), under what tried to add it, in the gallery's Field.Error. A
  sign-in that ended says so with a link to sign in again; anything else says what to do in the catalog's words.
-->
<script lang="ts">
  import { resolve } from "$app/paths";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";

  let { id, message, signIn }: { id?: string; message: string; signIn: boolean } = $props();
</script>

<Field.Error {id}>
  {#if signIn}
    That sign-in ended. <a class="underline" href={resolve("/login")}>Sign in</a> again, then add the picture.
  {:else}
    {message}
  {/if}
</Field.Error>
