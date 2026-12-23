// One conversion in its own process, so a decoder that crashes or hangs takes only that process.
// See docs/design.md.
import { convert } from "./convert.ts";
import { sealMemory, startNoProcess } from "./seal.ts";

export type Job = { readonly bytes: Uint8Array };

sealMemory();
startNoProcess();

process.once("message", (message: unknown) => {
  const { bytes } = message as Job;
  void convert(bytes instanceof Uint8Array ? bytes : new Uint8Array()).then((result) => {
    // The parent ends this process once the answer arrives; disconnecting here could drop a large answer unsent.
    process.send?.(result);
  });
});
