<script lang="ts">
  import { Icon, type IconName } from "@unset-sh/ui/components/icon/index.js";
  import { searchEngineLabel } from "#lib/search.ts";
  let { engines }: { engines: readonly string[] } = $props();
  const known: Record<string, { label: string; icon: IconName }> = {
    brave: { label: "Brave", icon: "simple:brave" },
    "brave.images": { label: "Brave Images", icon: "simple:brave" },
    "brave.videos": { label: "Brave Videos", icon: "simple:brave" },
    "brave.news": { label: "Brave News", icon: "simple:brave" },
    "duckduckgo images": { label: "DuckDuckGo Images", icon: "simple:duckduckgo" },
    "duckduckgo videos": { label: "DuckDuckGo Videos", icon: "simple:duckduckgo" },
    "duckduckgo news": { label: "DuckDuckGo News", icon: "simple:duckduckgo" },
    duckduckgo: { label: "DuckDuckGo", icon: "simple:duckduckgo" },
    mojeek: { label: "Mojeek", icon: "simple:mojeek" },
    wikipedia: { label: "Wikipedia", icon: "simple:wikipedia" },
  };
</script>

{#if engines.length > 0}
  <p class="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
    <span>Found via</span>
    {#each engines as engine, index (engine.toLowerCase())}
      {@const identity = Object.hasOwn(known, engine.toLowerCase()) ? known[engine.toLowerCase()] : undefined}
      {#if index > 0}<span aria-hidden="true">·</span>{/if}
      <span class="inline-flex items-center gap-1.5 break-all"
        >{#if identity}<Icon name={identity.icon} size={16} />{/if}{identity?.label ?? searchEngineLabel(engine)}</span
      >
    {/each}
  </p>
{/if}
