<script lang="ts">
  // Setup › Confirmations › Choose a method: a passkey (recommended), an authenticator app, or a code by email.
  import SetupPage from "#lib/components/setup/setup-page.svelte";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { resolve } from "$app/paths";

  const choices = [
    { href: resolve("/setup/passkey"), title: "Passkey", hint: "Use your device or password manager.", best: true },
    {
      href: resolve("/setup/authenticator"),
      title: "Authenticator app",
      hint: "Enter a code from an app.",
      best: false,
    },
    {
      href: resolve("/setup/security-email"),
      title: "Email code",
      hint: "Receive a security code from unset.",
      best: false,
    },
  ];
</script>

<SetupPage
  eyebrow="Confirmations · Choose a method"
  title="How would you like to confirm?"
  description="Choose a method for sensitive actions on unset."
>
  <ul class="m-0 grid list-none gap-3 p-0">
    {#each choices as choice (choice.href)}
      <li>
        <a
          href={choice.href}
          class="grid gap-1 rounded-md border p-4 text-foreground no-underline hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          <span class="flex items-baseline justify-between gap-3">
            <span class="font-medium">{choice.title}</span>
            {#if choice.best}<span class="text-xs text-muted-foreground">Recommended</span>{/if}
          </span>
          <span class="text-sm text-muted-foreground">{choice.hint}</span>
        </a>
      </li>
    {/each}
  </ul>
  {#snippet actions()}
    <Button href={resolve("/setup/passkey")} variant="ghost" class="h-12">Back</Button>
  {/snippet}
</SetupPage>
