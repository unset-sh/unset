// A conversion job for worker.test.ts that misbehaves as its input's first letter says: C closes its channel, D dies,
// H writes its process id to the path that follows and then never answers. Any other input is converted as job.ts does.
import { writeFileSync } from "node:fs";
import { convert } from "./convert.ts";

process.once("message", (message: unknown) => {
  const { bytes } = message as { bytes: Uint8Array };
  const text = new TextDecoder().decode(bytes.subarray(0, 512));
  if (text.startsWith("C")) process.disconnect?.();
  else if (text.startsWith("D")) process.exit(1);
  else if (text.startsWith("H")) writeFileSync(text.slice(1), String(process.pid));
  else return void convert(bytes).then((result) => void process.send?.(result));
  setInterval(() => undefined, 1_000);
});
