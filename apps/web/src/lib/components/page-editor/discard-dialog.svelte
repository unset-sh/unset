<!-- Discarding unsaved words asks first. -->
<script lang="ts">
  import * as AlertDialog from "@unset-sh/ui/components/ui/alert-dialog/index.js";

  let {
    open = $bindable(false),
    ondiscard,
    onCloseAutoFocus,
  }: { open?: boolean; ondiscard: () => void; onCloseAutoFocus: (event: Event) => void } = $props();
</script>

<AlertDialog.Root bind:open>
  <AlertDialog.Content {onCloseAutoFocus}>
    <AlertDialog.Header>
      <AlertDialog.Title>Discard your changes?</AlertDialog.Title>
      <AlertDialog.Description>Your page goes back to how it was when you opened it.</AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>Keep editing</AlertDialog.Cancel>
      <AlertDialog.Action
        variant="destructive"
        onclick={() => {
          open = false;
          ondiscard();
        }}>Discard</AlertDialog.Action
      >
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
