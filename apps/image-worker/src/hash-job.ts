// One PDQ hash in its own process: the converted WebP in, its hash out, never in the process that decoded the upload.
import { hashWebp } from "./hash.ts";
import { sealMemory } from "./seal.ts";

export type HashJob = { readonly webp: Uint8Array };
export type Hashed = { readonly ok: true; readonly hash: string; readonly quality: number } | { readonly ok: false };

sealMemory();

process.once("message", (message: unknown) => {
  const { webp } = message as HashJob;
  void hashWebp(webp instanceof Uint8Array ? webp : new Uint8Array()).then(
    (found): void => void process.send?.(found === undefined ? { ok: false } : { ok: true, ...found }),
    (): void => {
      process.stderr.write("hash job failed\n");
      process.send?.({ ok: false });
    },
  );
});
