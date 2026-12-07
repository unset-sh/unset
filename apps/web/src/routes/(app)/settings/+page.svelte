<script lang="ts">
  import { resolve } from "$app/paths";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import { SETTINGS_GROUPS } from "#lib/shell/settings.ts";
  import { staticRoute } from "#lib/static-route.ts";
</script>

<svelte:head><title>Settings · Unset</title></svelte:head>

<header class="flex flex-col gap-2">
  <h1 class="font-heading text-2xl font-semibold tracking-tight">Settings</h1>
  <p class="text-sm leading-relaxed text-muted-foreground">
    Make Unset yours. Manage your account, experience and privacy.
  </p>
</header>
{#each SETTINGS_GROUPS as group (group.label)}
  <Card.Root>
    <Card.Header><Card.Title><h2>{group.label}</h2></Card.Title></Card.Header>
    <Card.Content>
      <ul class="m-0 flex list-none flex-col divide-y p-0">
        {#each group.pages as item (item.route)}
          <li>
            <a
              href={resolve(...staticRoute(item.route))}
              class="flex min-h-16 items-center gap-4 rounded-md py-4 hover:bg-accent"
            >
              <Icon name={item.icon} size={20} class="shrink-0 text-muted-foreground" />
              <span class="flex min-w-0 flex-1 flex-col gap-1">
                <span class="text-sm font-medium">{item.label}</span>
                <span class="text-sm text-muted-foreground">{item.description}</span>
              </span>
              <Icon name="tabler:chevron-right" size={20} class="shrink-0 text-muted-foreground" />
            </a>
          </li>
        {/each}
      </ul>
    </Card.Content>
  </Card.Root>
{/each}
