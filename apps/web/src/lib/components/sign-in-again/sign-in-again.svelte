<!--
  "Sign in again", for a page whose answer was that this sign-in predates a permission unset now asks for. A plain form
  (no script needed): routes/login/again asks the account's server again and comes back here. This session stays until
  the new sign-in is there.
-->
<script lang="ts">
  import { page } from "$app/state";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";

  let { label = "Sign in again" }: { label?: string } = $props();
</script>

<form method="POST" action="/login/again">
  <input type="hidden" name="next" value={page.url.pathname + page.url.search} />
  <Button type="submit" variant="outline"><Icon name="tabler:refresh" size={16} />{label}</Button>
</form>
