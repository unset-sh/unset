// Marks this process non-dumpable, so another process of its user cannot open its memory or environment through /proc
// or attach to it. It holds from this call on, not before; it does not separate the processes otherwise
// (docs/design.md says what they share).
import { dlopen, FFIType } from "bun:ffi";

/** prctl(2) `PR_SET_DUMPABLE`. */
const PR_SET_DUMPABLE = 4;

/** Linux, which the image runs; elsewhere (development) nothing changes. */
export function sealMemory(): void {
  if (process.platform !== "linux") return;
  const { i32, u64 } = FFIType;
  const libc = dlopen("libc.so.6", { prctl: { args: [i32, u64, u64, u64, u64], returns: i32 } });
  if (libc.symbols.prctl(PR_SET_DUMPABLE, 0n, 0n, 0n, 0n) !== 0) throw new Error("prctl(PR_SET_DUMPABLE) failed");
}
