<!-- The link that lets a keyboard user jump past the header to the page's `main` (id="main"). -->
<script lang="ts">
  import { SHELL_TEXT as T } from "#lib/shell/nav.ts";
</script>

<a
  href="#main"
  class="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2"
  >{T.skip}</a
>
