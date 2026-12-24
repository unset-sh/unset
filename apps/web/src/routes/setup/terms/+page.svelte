<script lang="ts">
  // Setup › Account: the terms and the privacy notice, each a row that opens it, and one button that agrees to both.
  import SetupPage from "#lib/setup/setup-page.svelte";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { resolve } from "$app/paths";
  import SignOutNote from "#lib/shell/sign-out-note.svelte";
  import { asOpened } from "#lib/shell/opened-for.ts";
  import type { Attachment } from "svelte/attachments";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const focus: Attachment<HTMLElement> = (node) => node.focus();
  const DOCUMENTS = [
    { document: "terms", label: "Terms of service", summary: "What you and unset agree to when you use it." },
    { document: "privacy", label: "Privacy notice", summary: "What unset keeps about you, where, and for how long." },
  ] as const;
</script>

<SetupPage
  eyebrow="Account"
  step="account"
  title={data.changed ? "Our terms have changed" : "A few things to agree to"}
  description="Please read our terms and privacy notice before continuing."
>
  <ul class="m-0 grid list-none gap-3 p-0">
    {#each DOCUMENTS as item (item.document)}
      <li>
        <a
          href={resolve("/legal/[document=legal]", { document: item.document })}
          class="flex min-h-14 items-center justify-between gap-3 rounded-lg border px-4 py-3 hover:bg-muted"
          ><span class="grid"
            ><span class="font-medium">{item.label}</span><span class="text-sm text-muted-foreground"
              >{item.summary}</span
            ></span
          ><span class="text-sm text-muted-foreground">Read</span></a
        >
      </li>
    {/each}
  </ul>
  <p class="m-0 text-sm text-muted-foreground">By choosing Agree and continue, you accept both documents.</p>
  {#if form?.error}
    <Alert.Root variant="destructive" role="alert" tabindex={-1} {@attach focus}>
      <Alert.Description>{form.error}</Alert.Description>
    </Alert.Root>
  {/if}
  {#snippet actions()}
    <form method="POST" autocomplete="off" action={asOpened("")} class="grid">
      <input type="hidden" name="terms" value={data.versions.terms} />
      <input type="hidden" name="privacy" value={data.versions.privacy} />
      <Button type="submit" class="h-12">Agree and continue</Button>
    </form>
    <form method="POST" autocomplete="off" action={asOpened("/logout")} class="grid">
      <Button type="submit" variant="ghost" class="h-12">Sign out</Button>
      <SignOutNote />
    </form>
  {/snippet}
</SetupPage>
