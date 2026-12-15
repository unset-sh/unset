// The settings from $app/env/private, and the process note as the SvelteKit side reads it (note.ts). Under the built
// server, server.ts has published the note; under `vite dev` nothing has. While SvelteKit builds, no settings are read.

import { building } from "$app/env";
import * as env from "$app/env/private";
import { webConfig, type WebConfig } from "./config/web.ts";
import type { AgentLane } from "./agents/paths.ts";
import { publishedNote, type Shutdown } from "./note.ts";

const note = publishedNote();

export const config: WebConfig = building ? ({} as WebConfig) : webConfig(env);
/** Shutdown steps; under `vite dev` nobody runs them. */
export const shutdown: Shutdown = note?.shutdown ?? { draining: [], close: [] };
/** The shared rate-limit store server.ts built, if any; none under `vite dev`. */
export const sharedBuckets = note?.sharedBuckets;
/** The build's stylesheet path for the gate's refusal page (server.ts sets it once it has loaded the build, so it is
 * read here per call); none under `vite dev`. */
export const stylesheet = (): string | undefined => note?.stylesheet;
/** Tells server.ts the hook logged this request; under `vite dev` there is no platform request and no server.ts. */
export const markLogged = (platform: App.Platform | undefined): void => {
  if (platform) note?.logged.add(platform.req);
};
/** Hands server.ts the agents' lane; under `vite dev` there is no server.ts, and agents cannot connect. */
export const publishAgentLane = (lane: AgentLane): void => {
  if (note) note.agentLane = lane;
};
