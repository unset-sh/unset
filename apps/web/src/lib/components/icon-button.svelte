<!--
  A button that shows only an icon. Its name is the icon's visually hidden label, and a tooltip shows the same words on
  hover and focus. Each button brings its own Tooltip.Provider, so it works in a dialog, a portal or alone. Other Button
  props pass through.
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
