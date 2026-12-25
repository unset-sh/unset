<!--
  A community tab's cards or their editor. When one of its pictures fails because this member's sign-in does not let
  unset ask for it (pictures-sign-in.ts), one notice above them all offers to sign in again; the pictures keep their
  placeholders and nothing is sent anywhere by itself. `signedIn`: a visitor's pictures never need it.
-->
<script lang="ts">
  import { type Snippet, untrack } from "svelte";
  import { messageOf } from "#lib/errors/index.ts";
  import SignInAgain from "#lib/components/sign-in-again/sign-in-again.svelte";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { askWhy, setPicturesSignIn } from "./pictures-sign-in.ts";

  let { signedIn, children }: { signedIn: boolean; children: Snippet } = $props();

  let needed = $state(false);
  const failed = askWhy(() => (needed = true));
  // Once: signing in or out loads a new document.
  if (untrack(() => signedIn))
    setPicturesSignIn({
      get needed() {
        return needed;
      },
      failed,
    });
</script>

{#if needed}
  <Alert.Root>
    <Alert.Description>
      <p>{messageOf("community.pictures_sign_in_again")}</p>
      <div class="mt-2"><SignInAgain /></div>
    </Alert.Description>
  </Alert.Root>
{/if}
{@render children()}
