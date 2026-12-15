// Which libvips loaders a process may use: every loader is blocked but the ones named (sharp's `block`/`unblock`). Each
// child process sets its own list once; tests that run both in one process switch between them.
import sharp from "sharp";

let allowed = "";

export function allowOnly(loaders: readonly string[]): void {
  const key = loaders.join(",");
  if (allowed === key) return;
  sharp.block({ operation: ["VipsForeignLoad"] });
  sharp.unblock({ operation: [...loaders] });
  // One job per process: no decoded pixels kept between jobs, one thread per operation.
  sharp.cache(false);
  sharp.concurrency(1);
  allowed = key;
}
