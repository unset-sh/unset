<!--
  A button that shows only an icon (Alex, 2026-12-02: an icon wherever one can stand for the words). Its name is the
  icon's visually hidden label, and a tooltip shows the same words on hover and focus, as shadcn-svelte composes it:
  Tooltip.Trigger hands its props to the Button (https://shadcn-svelte.com/docs/components/tooltip). Each button
  brings its own Tooltip.Provider, as shadcn/ui's Tooltip does, so it works in a dialog, a portal or a test alone.
  Every other Button prop passes through. Chat sets no inline style, so it uses Icon's label alone, not this.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { mergeProps } from "@unset-sh/ui/merge-props.js";
  import { Icon, type IconName } from "@unset-sh/ui/components/icon/index.js";
  import { Button, type ButtonProps } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Tooltip from "@unset-sh/ui/components/ui/tooltip/index.js";

  let {
    icon,
    label,
    size = "icon-sm",
    iconSize = 16,
    children,
    ref = $bindable(null),
    ...rest
  }: Omit<ButtonProps, "children"> & {
    icon: IconName;
    /** What the button does, read out and shown in the tooltip: "Remove Phone passkey". */
    label: string;
    iconSize?: 16 | 20 | 24;
    /** Drawn after the icon, such as a count badge. */
    children?: Snippet;
  } = $props();
</script>

<Tooltip.Provider>
  <Tooltip.Root>
    <Tooltip.Trigger>
      {#snippet child({ props })}
        <Button bind:ref {...mergeProps(props, rest)} {size}
          ><Icon name={icon} size={iconSize} {label} />{@render children?.()}</Button
        >
      {/snippet}
    </Tooltip.Trigger>
    <Tooltip.Content>{label}</Tooltip.Content>
  </Tooltip.Root>
</Tooltip.Provider>
