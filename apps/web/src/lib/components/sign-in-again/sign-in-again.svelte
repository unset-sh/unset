<!--
  "Sign in again", for a page whose answer was that this sign-in predates a permission unset now asks for. A plain form
  (no script needed): routes/login/again asks the account's server again and comes back here, or to `next`.
  This session stays until the new sign-in is there. It names the member this page was drawn for, so an old window never
  acts for whoever signed in since.
-->
<script lang="ts">
  import { page } from "$app/state";
  import { asOpened } from "#lib/shell/opened-for.ts";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";

  let { label = "Sign in again", next = page.url.pathname + page.url.search }: { label?: string; next?: string } =
    $props();
</script>

<form method="POST" autocomplete="off" action={asOpened("/login/again")}>
  <input type="hidden" name="next" value={next} />
  <Button type="submit" variant="outline"><Icon name="tabler:refresh" size={16} />{label}</Button>
</form>
