// Route parameter matchers, as kit 3.2.0 reads them: `params` from `defineParams` (a route says `[actor=actor]`).
import { defineParams } from "@sveltejs/kit/params";
import { actor } from "./actor.ts";

export const params = defineParams({ actor });
