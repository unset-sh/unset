<!--
  The site's one right-click menu, around the whole shell (rules: #lib/shell/context-menu.ts). Bits UI's trigger always
  prevents the browser's menu and starts a long-press, both wrong for a whole page, so only `oncontextmenu` is passed on,
  and only when `collect` has something to offer. The trigger's id is fixed: Bits UI's generated ids would change the HTML
  between requests and break its ETag.
-->
<script lang="ts">
  import { type Snippet, tick } from "svelte";
  import { page } from "$app/state";
  import ActionRows from "#lib/shell/action-rows.svelte";
  import * as ContextMenu from "@unset-sh/ui/components/ui/context-menu/index.js";
  import {
    type Collected,
    collect,
    type ContextAction,
    type ContextGroup,
    opensMenu,
    sharedAddress,
  } from "#lib/shell/context-menu.ts";

  let { children }: { children: Snippet } = $props();

  let menu = $state<Collected | null>(null);
  let note = $state("");
  let restore: Element | null = null;

  const openInNewTab = (href: string) => void window.open(href, "_blank", "noopener");

  // What the page itself offers where nothing else applies.
  const pageGroups = (): ContextGroup[] => [
    {
      actions: [
        { label: "Back", onSelect: () => history.back() },
        { label: "Reload", onSelect: () => location.reload() },
        {
          label: "Copy link to this page",
          onSelect: () => navigator.clipboard.writeText(sharedAddress(page.url.href)),
        },
      ],
    },
  ];

  async function run(action: ContextAction) {
    try {
      await action.onSelect();
    } catch {
      note = "";
      await tick();
      note = "The browser did not allow that.";
    }
  }

  function closeFocus(event: Event) {
    const next = menu?.closeFocus?.() ?? null;
    event.preventDefault();
    if (next !== null) void tick().then(() => document.getElementById(next)?.focus());
    else if (restore instanceof HTMLElement) restore.focus();
  }

  function framed(props: Record<string, unknown>): Record<string, unknown> {
    const { style: _style, onpointerdown: _longPress, ...rest } = props;
    const show = props.oncontextmenu;
    return {
      ...rest,
      oncontextmenu: (event: MouseEvent): void => {
        if (!opensMenu(event) || !(event.target instanceof Element)) return;
        const found = collect(event.target, getSelection()?.toString() ?? "", openInNewTab, pageGroups());
        if (found === null) return;
        menu = found;
        restore = document.activeElement;
        if (typeof show === "function") (show as (event: MouseEvent) => void)(event);
      },
    };
  }
</script>

<ContextMenu.Root>
  <ContextMenu.Trigger id="site-context-menu">
    {#snippet child({ props })}
      <div {...framed(props)} class="contents">{@render children()}</div>
    {/snippet}
  </ContextMenu.Trigger>
  <!-- Below the pointer, so Bits UI's shift (along the menu's side only) keeps it on a narrow screen; see ActionRows. -->
  <ContextMenu.Content class="w-56" side="bottom" collisionPadding={8} onCloseAutoFocus={closeFocus}>
    {#if menu !== null}
      <ActionRows Menu={ContextMenu} groups={menu.groups} {run} />
      <ContextMenu.Separator />
      <ContextMenu.Group>
        <ContextMenu.GroupHeading>{menu.hint}</ContextMenu.GroupHeading>
      </ContextMenu.Group>
    {/if}
  </ContextMenu.Content>
</ContextMenu.Root>
<p role="status" class="sr-only">{note}</p>
