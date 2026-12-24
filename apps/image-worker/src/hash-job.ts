// The PDQ hashes of one file, in their own process: the converted WebP in, its hashes out, never in the process that decoded the upload.
import { hashWebp } from "./hash.ts";
import type { PdqHash } from "./pdq.ts";
import { sealMemory, startNoProcess } from "./seal.ts";

export type HashJob = { readonly webp: Uint8Array };
export type Hashed = { readonly ok: true; readonly hashes: readonly PdqHash[] } | { readonly ok: false };

sealMemory();
startNoProcess();

process.once("message", (message: unknown) => {
  const { webp } = message as HashJob;
  void hashWebp(webp instanceof Uint8Array ? webp : new Uint8Array()).then(
    (hashes): void => void process.send?.(hashes === undefined ? { ok: false } : { ok: true, hashes }),
    (): void => {
      process.stderr.write("hash job failed\n");
      process.send?.({ ok: false });
    },
  );
});
