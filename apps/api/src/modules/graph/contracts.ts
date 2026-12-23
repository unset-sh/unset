// What the graph routes call (src/modules/graph/graph.ts `createGraph`). No Elysia here.
import type { Failure, Graph } from "./graph.ts";

/** Why a graph call did not work; chat answers its lookups with the same words. */
export type { Failure };

export type GraphPort = Pick<
  Graph,
  | "side"
  | "sync"
  | "ask"
  | "end"
  | "answer"
  | "removeFollower"
  | "inbox"
  | "chosen"
  | "choose"
  | "closed"
  | "safety"
  | "block"
  | "unblock"
  | "mute"
  | "hidden"
>;
