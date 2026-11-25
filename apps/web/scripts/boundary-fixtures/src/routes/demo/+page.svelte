<script lang="ts">
  // Refused: a page component runs in the browser and never holds the backend client.
  import { treaty } from "@elysia/eden";

  const client = treaty;
</script>

<p>{typeof client}</p>
