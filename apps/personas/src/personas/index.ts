// The cast. The pilot runs the first four; the rest of the planned cast joins after it.
import type { Persona } from "../persona.ts";
import { amara } from "./amara.ts";
import { jordan } from "./jordan.ts";
import { kenji } from "./kenji.ts";
import { maya } from "./maya.ts";

export const CAST: readonly Persona[] = [maya, kenji, amara, jordan];
