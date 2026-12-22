// What the graph routes call (src/domains/graph/graph.ts `createGraph`). No Elysia here.
import type { Graph } from "../../domains/graph/graph.ts";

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
