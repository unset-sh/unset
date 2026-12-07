<script lang="ts">
  // A community's tabs, under the shell's navbar: an underline marks the page showing. Members is for members only.
  import { resolve } from "$app/paths";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";

  let { actor, current, member }: { actor: string; current: "overview" | "members"; member: boolean } = $props();

  const tab =
    "text-muted-foreground hover:text-foreground aria-[current=page]:text-foreground relative flex min-h-11 items-center gap-2 px-3 text-sm font-medium after:absolute after:inset-x-2 after:-bottom-px after:h-[3px] after:rounded-full aria-[current=page]:after:bg-foreground";
</script>

<nav aria-label="Community" class="border-b">
  <ul class="flex gap-1 overflow-x-auto">
    <li>
      <a
        href={resolve("/(app)/@[actor=actor]", { actor })}
        aria-current={current === "overview" ? "page" : undefined}
        class={tab}><Icon name="tabler:home" size={16} />Overview</a
      >
    </li>
    {#if member}
      <li>
        <a
          href="{resolve('/(app)/@[actor=actor]', { actor })}?tab=members"
          aria-current={current === "members" ? "page" : undefined}
          class={tab}><Icon name="tabler:users" size={16} />Members</a
        >
      </li>
    {/if}
  </ul>
</nav>
