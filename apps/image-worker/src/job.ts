// One conversion in its own process, so a decoder that crashes, hangs or is exploited takes only that process.
// See docs/design.md.
import { convert } from "./convert.ts";

export type Job = { readonly bytes: Uint8Array; readonly longestSide: number };

process.once("message", (message: unknown) => {
  const { bytes, longestSide } = message as Job;
  void convert(bytes instanceof Uint8Array ? bytes : new Uint8Array(), longestSide).then((result) => {
    // The parent ends this process once the answer arrives; disconnecting here could drop a large answer unsent.
    process.send?.(result);
  });
});
