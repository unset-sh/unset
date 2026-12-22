<script lang="ts">
 import markDark from '$brand-logo/unset-f2-on-dark.svg';
 import markLight from '$brand-logo/unset-f2-on-light.svg';
	import { AspectRatio } from "$lib/registry/ui/aspect-ratio/index.js";
</script>

<div class="w-full max-w-sm">
	<AspectRatio ratio={16 / 9}>
		<div class="size-full rounded-lg bg-background">
			<img src={markDark} alt="unset.sh" class="mark-dark size-full object-contain p-8" />
			<img src={markLight} alt="unset.sh" class="mark-light size-full object-contain p-8" />
		</div>
	</AspectRatio>
</div>

<style>
	.mark-light, :global([data-theme="light"]) .mark-dark { display: none; }
	:global([data-theme="light"]) .mark-light { display: block; }
</style>
