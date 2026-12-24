// What a process gives up for good before it sees a picture. sealMemory marks it non-dumpable, so another process of its
// user cannot open its memory or environment through /proc or attach to it. startNoProcess takes away starting others:
// the parent ends the job it started and nothing else, so what a job had started would live on beside the next picture.
// Both hold from the call on, not before; they do not separate the processes otherwise (docs/design.md says what they
// share).
import { dlopen, FFIType, ptr } from "bun:ffi";

/** prctl(2). */
const PR_SET_DUMPABLE = 4;
const PR_SET_NO_NEW_PRIVS = 38;

/** Linux, which the image runs; elsewhere (development) nothing changes. */
export function sealMemory(): void {
  if (process.platform !== "linux") return;
  if (libc().prctl(PR_SET_DUMPABLE, 0n, 0n, 0n, 0n) !== 0) throw new Error("prctl(PR_SET_DUMPABLE) failed");
}

function libc() {
  const { i32, i64, u64 } = FFIType;
  return dlopen("libc.so.6", {
    prctl: { args: [i32, u64, u64, u64, u64], returns: i32 },
    syscall: { args: [i64, u64, u64, u64], returns: i64 },
  }).symbols;
}

/** The architectures of our images: linux/audit.h's name for each, and its numbers in the kernel's system call tables. */
const CALLS = {
  x64: { arch: 0xc000003e, seccomp: 317, clone: 56, clone3: 435, refused: [57, 58, 59, 322] },
  arm64: { arch: 0xc00000b7, seccomp: 277, clone: 220, clone3: 435, refused: [221, 281] },
} as const;

/**
 * Refuses this process, all its threads and whatever they become to start a process or another program (seccomp(2)). A
 * new thread is a `clone` too and stays allowed, which sharp needs. `clone3` keeps its flags in memory, where a filter
 * cannot read them, so it is answered as unknown and libc falls back to `clone`.
 * https://docs.kernel.org/userspace-api/seccomp_filter.html
 */
export function startNoProcess(): void {
  if (process.platform !== "linux") return;
  const calls = CALLS[process.arch as keyof typeof CALLS] as (typeof CALLS)[keyof typeof CALLS] | undefined;
  if (calls === undefined) throw new Error(`no system call numbers for ${process.arch}`);
  const { prctl, syscall } = libc();
  // The kernel asks for it from a process without rights; the container sets it already.
  if (prctl(PR_SET_NO_NEW_PRIVS, 1n, 0n, 0n, 0n) !== 0) throw new Error("prctl(PR_SET_NO_NEW_PRIVS) failed");
  const filter = program(calls);
  const header = new DataView(new ArrayBuffer(16));
  header.setUint16(0, filter.byteLength / 8, true);
  header.setBigUint64(8, BigInt(ptr(filter)), true);
  const [SECCOMP_SET_MODE_FILTER, SECCOMP_FILTER_FLAG_TSYNC] = [1n, 1n];
  if (syscall(calls.seccomp, SECCOMP_SET_MODE_FILTER, SECCOMP_FILTER_FLAG_TSYNC, BigInt(ptr(header.buffer))) !== 0n)
    throw new Error("seccomp(SECCOMP_SET_MODE_FILTER) failed");
}

/** The filter, in classic BPF: linux/bpf_common.h's codes, linux/seccomp.h's answers and `struct seccomp_data`. */
function program({ arch, clone, clone3, refused }: (typeof CALLS)[keyof typeof CALLS]): Uint8Array {
  const [LOAD, EQUAL, AT_LEAST, ANY_BIT, ANSWER] = [0x20, 0x15, 0x35, 0x45, 0x06];
  const [NR, ARCH, FIRST_ARGUMENT] = [0, 4, 16];
  const [ALLOW, KILL, EPERM, ENOSYS] = [0x7fff0000, 0x80000000, 0x00050001, 0x00050026];
  const CLONE_THREAD = 0x10000;
  /** x86-64's second table of the same calls (the x32 ABI) starts here; arm64 has no call this high. */
  const SECOND_TABLE = 0x40000000;
  // Each step: the code, how many steps to skip if it holds, how many if not, and its value.
  const steps = [
    [LOAD, 0, 0, ARCH],
    [EQUAL, 1, 0, arch],
    [ANSWER, 0, 0, KILL],
    [LOAD, 0, 0, NR],
    [AT_LEAST, 0, 1, SECOND_TABLE],
    [ANSWER, 0, 0, EPERM],
    [EQUAL, 0, 1, clone3],
    [ANSWER, 0, 0, ENOSYS],
    ...refused.flatMap((call) => [
      [EQUAL, 0, 1, call],
      [ANSWER, 0, 0, EPERM],
    ]),
    [EQUAL, 1, 0, clone],
    [ANSWER, 0, 0, ALLOW],
    [LOAD, 0, 0, FIRST_ARGUMENT],
    [ANY_BIT, 0, 1, CLONE_THREAD],
    [ANSWER, 0, 0, ALLOW],
    [ANSWER, 0, 0, EPERM],
  ] as const;
  const bytes = new DataView(new ArrayBuffer(steps.length * 8));
  steps.forEach(([code = 0, held = 0, not = 0, value = 0], at) => {
    bytes.setUint16(at * 8, code, true);
    bytes.setUint8(at * 8 + 2, held);
    bytes.setUint8(at * 8 + 3, not);
    bytes.setUint32(at * 8 + 4, value, true);
  });
  return new Uint8Array(bytes.buffer);
}
