// One conversion in its own process, so a decoder that crashes, hangs or is exploited takes only that process and
// the bytes it was sent. The parent starts it with Bun.spawn (https://bun.com/docs/runtime/child-process, Bun 1.4.5):
// an empty environment, a time limit after which it is killed, and Bun's IPC channel with structured clone
// ("advanced" serialization), which carries the bytes in and the result out with no format of our own.
import { convert } from "./convert.ts";

export type Job = { readonly bytes: Uint8Array; readonly longestSide: number };

process.once("message", (message: unknown) => {
  const { bytes, longestSide } = message as Job;
  void convert(bytes instanceof Uint8Array ? bytes : new Uint8Array(), longestSide).then((result) => {
    // The parent ends this process once the answer arrives; disconnecting here could drop a large answer unsent.
    process.send?.(result);
  });
});
