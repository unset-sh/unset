<!--
  The unset.sh logo as the brand guide sizes it for a header: F2 at 146px wide from `sm` up, 07 alone at 28px on a
  phone. Each comes in its on-light and on-dark file; the one for the current theme shows. The pictures are
  decorative and the hidden text names the link, so it reads the same whichever picture shows.
-->
<script lang="ts">
  import f2Light from "@unset-sh/brand/logo/unset-f2-on-light.svg";
  import f2Dark from "@unset-sh/brand/logo/unset-f2-on-dark.svg";
  import markLight from "@unset-sh/brand/logo/unset-07-on-light.svg";
  import markDark from "@unset-sh/brand/logo/unset-07-on-dark.svg";
  import { SHELL_TEXT as T } from "#lib/shell/nav.ts";
</script>

<img src={f2Light} alt="" width="146" height="28" class="hidden h-auto w-[146px] sm:block dark:sm:hidden" />
<img src={f2Dark} alt="" width="146" height="28" class="hidden h-auto w-[146px] dark:sm:block" />
<img src={markLight} alt="" width="28" height="28" class="size-7 sm:hidden dark:hidden" />
<img src={markDark} alt="" width="28" height="28" class="hidden size-7 dark:block dark:sm:hidden" />
<span class="sr-only">{T.brandName}{T.brandSuffix}</span>
