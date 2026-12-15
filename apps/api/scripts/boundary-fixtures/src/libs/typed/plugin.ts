import type { Client } from "./create.ts";

export const typed = (client: Client) => client.ready;
