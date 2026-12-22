// Closes this process's memory, environment and open files to other processes of the same user, so a job taken over by a
// hostile picture cannot read the server or another job. See docs/design.md.
import { dlopen, FFIType } from "bun:ffi";

/** prctl(2) `PR_SET_DUMPABLE`. */
const PR_SET_DUMPABLE = 4;

/** Marks the process non-dumpable. Linux, which the image runs; elsewhere (development) nothing changes. */
export function sealMemory(): void {
  if (process.platform !== "linux") return;
  const { i32, u64 } = FFIType;
  const libc = dlopen("libc.so.6", { prctl: { args: [i32, u64, u64, u64, u64], returns: i32 } });
  if (libc.symbols.prctl(PR_SET_DUMPABLE, 0n, 0n, 0n, 0n) !== 0) throw new Error("prctl(PR_SET_DUMPABLE) failed");
}
