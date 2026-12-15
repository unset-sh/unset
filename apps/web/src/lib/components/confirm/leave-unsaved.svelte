<!--
  Leaving a page with unsaved changes asks first, in the app's own dialog rather than the browser's confirm(). Staying
  returns focus to what the member used to leave; leaving carries the navigation on (leave.ts). Closing the tab or
  reloading is the browser's own question (SvelteKit beforeNavigate, `willUnload`).
-->
<script lang="ts">
  import { beforeNavigate, goto } from "$app/navigation";
  import * as AlertDialog from "@unset-sh/ui/components/ui/alert-dialog/index.js";
  import { focusReturn } from "./focus-return.ts";
  import { type Resume, resumeOf } from "./leave.ts";

  let { unsaved }: { /** Whether leaving now would lose changes. */ unsaved: () => boolean } = $props();

  let open = $state(false);
  let held: Resume | null = null;
  let letting = false;
  const focus = focusReturn();

  beforeNavigate((navigation) => {
    if (letting) {
      letting = false;
      return;
    }
    if (!unsaved()) return;
    navigation.cancel();
    if (navigation.willUnload) return;
    held = resumeOf(navigation, location.origin);
    if (held === null) return;
    focus.from();
    open = true;
  });

  function leave() {
    const resume = held;
    held = null;
    open = false;
    if (resume === null) return;
    letting = true;
    if (resume.kind === "history") history.go(resume.delta);
    else if (resume.kind === "form") resume.form.requestSubmit(resume.submitter);
    // eslint-disable-next-line svelte/no-navigation-without-resolve -- the router's own target, already resolved
    else if (resume.kind === "app") void goto(resume.url);
    else location.assign(resume.url);
  }
</script>

<AlertDialog.Root bind:open>
  <AlertDialog.Content onCloseAutoFocus={focus.restore}>
    <AlertDialog.Header>
      <AlertDialog.Title>Leave this page?</AlertDialog.Title>
      <AlertDialog.Description>Your unsaved changes will be lost.</AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>Keep editing</AlertDialog.Cancel>
      <AlertDialog.Action variant="destructive" onclick={leave}>Leave</AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
