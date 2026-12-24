// The automatic text checks over a short synthetic list, for tests of the routes that save a member's words.
import { createLogger } from "../../shared/log/index.ts";
import type { ServiceReport } from "../../shared/reports/report.ts";
import { listsFrom } from "../../shared/text-safety/lists.ts";
import { createTextSafety } from "../../shared/text-safety/screen.ts";

export const LISTED_ADDRESS = "https://blocked.example/known-abuse";
export const LISTED_TERM = "unset test abuse term";

/** `reports` holds what the checks filed. */
export function listedScreens() {
  const lists = listsFrom({ source: "test", urls: [LISTED_ADDRESS], terms: [LISTED_TERM] });
  if (lists === undefined) throw new Error("the test list is out of shape");
  const reports: ServiceReport[] = [];
  const textScreens = createTextSafety({
    lists: () => lists,
    review: (report) => {
      reports.push(report);
      return Promise.resolve("filed");
    },
    log: createLogger({ service: "test", commit: "0".repeat(40), env: "test", write: () => {} }),
  });
  return { textScreens, reports };
}
