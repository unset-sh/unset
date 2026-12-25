<script lang="ts">
  // The setup roadmap: each step and where the member is with it. Continue goes to the first required step left; with
  // those done the member goes back to unset.
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { resolve } from "$app/paths";
  import SetupPage from "#lib/setup/setup-page.svelte";
  import type { StepState } from "#lib/setup/steps.ts";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
  const LABEL: Record<StepState, string> = {
    done: "Done",
    next: "Next",
    "to-do": "To do",
    optional: "Optional",
    attention: "Needs attention",
    unread: "Needs attention",
  };
  /** Nothing is left, and nothing went unread that may be. */
  const ready = $derived(data.next === null && data.steps?.every((step) => step.state !== "unread") === true);
  const started = $derived(data.steps?.some((step) => step.state === "done") ?? false);
</script>

<SetupPage
  eyebrow="Setup roadmap"
  title={ready ? "Your account is ready" : started ? "Pick up where you left off" : "Make yourself at home"}
  description={ready
    ? "The required steps are done."
    : started
      ? "Your progress is saved. Continue with your next step."
      : "A few steps to make unset yours. You can return whenever you need."}
>
  {#if data.steps !== null}
    <ol class="m-0 grid list-none gap-1 p-0">
      {#each data.steps as step, index (step.id)}
        <li>
          <a href={resolve(step.href)} class="flex min-h-16 items-center gap-4 rounded-lg py-2 hover:bg-muted">
            <span
              class="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-sm"
              aria-hidden="true"
            >
              {#if step.state === "done"}<Icon name="done" size={16} />{:else}{index + 1}{/if}
            </span>
            <span class="grid flex-1">
              <span class="font-medium">{step.title}</span>
              <span class="text-sm text-muted-foreground">{step.hint}</span>
            </span>
            <span class="text-sm text-muted-foreground">{LABEL[step.state]}</span>
          </a>
        </li>
      {/each}
    </ol>
  {:else}
    <Alert.Root variant="destructive" role="alert"><Alert.Description>{data.error}</Alert.Description></Alert.Root>
  {/if}
  {#snippet actions()}
    {#if data.next !== null}
      <Button href={resolve(data.next.href)} class="h-12">Continue setup</Button>
    {:else}
      <Button href={resolve("/(app)/home")} class="h-12">Back to unset</Button>
    {/if}
  {/snippet}
</SetupPage>
