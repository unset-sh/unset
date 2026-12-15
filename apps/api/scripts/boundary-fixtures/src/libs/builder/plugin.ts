import { createClient, type Client } from "./create.ts";

export const builder = (): Client => createClient();
