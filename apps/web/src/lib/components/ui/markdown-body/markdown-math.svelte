<script lang="ts">
	let { token }: { token: { text?: string; raw?: string }; id?: string } = $props();
</script>

{token.text ?? token.raw ?? ""}
