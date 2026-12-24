// Test support: what a deletion goes ahead with once the route has let it through, its beginning kept nowhere.
import type { DeletionClaim } from "./contracts.ts";

export const confirmedClaim: DeletionClaim = {
  begun: false,
  begunSince: () => Promise.resolve(false),
  commit: () => Promise.resolve({ request: undefined }),
};
