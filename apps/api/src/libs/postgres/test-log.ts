// A log for a test that looks at something else.
import type { Logger } from "../../shared/log/index.ts";

export const silent: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} };
