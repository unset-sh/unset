// Whether chat is on, so a setup page numbers Messages among the steps only when the roadmap has it.
import { config } from "#lib/server/runtime.ts";
import type { LayoutServerLoad } from "./$types";

export const load: LayoutServerLoad = () => ({ chat: config.CHAT_ORIGIN !== undefined });
