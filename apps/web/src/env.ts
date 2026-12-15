// The web app's environment variables (https://svelte.dev/docs/kit/environment-variables): SvelteKit checks each one
// when the app starts and serves them from $app/env/private; lib/server/config/web.ts holds their fields and rules.
import { defineEnvVars } from "@sveltejs/kit/env";
import { building } from "$app/env";
import { envVars } from "#lib/server/config/env-vars.ts";
import { schema } from "#lib/server/config/web.ts";

export const variables = defineEnvVars(envVars(schema.fields, { building }));
