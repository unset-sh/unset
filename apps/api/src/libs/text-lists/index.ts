// The known-abuse lists as a JSON file the operator places (shape: shared/text-safety/lists.ts `listsFrom`), read at
// start and again on an interval, so a new list from its source needs no restart. A file that will not load refuses
// the start; a later bad copy keeps the lists already loaded.
import { listsFrom, type SafetyLists } from "../../shared/text-safety/lists.ts";
import type { Logger } from "../../shared/log/index.ts";

export async function loadListFile(path: string): Promise<SafetyLists> {
  const lists = listsFrom(await Bun.file(path).json());
  if (lists === undefined) throw new Error("the text safety list file is out of shape");
  return lists;
}

export type WatchedLists = {
  readonly current: () => SafetyLists;
  /** Reads the file again, or waits for the read under way. */
  readonly reload: () => Promise<void>;
  /** Ends the rereading. A read under way changes nothing any more. */
  readonly stop: () => void;
};

export async function watchListFile(
  path: string,
  log: Logger,
  everyMs: number,
  load: (path: string) => Promise<SafetyLists> = loadListFile,
): Promise<WatchedLists> {
  let lists = await load(path);
  log.info("text_check.lists_loaded", { count: lists.size });
  let stopped = false;
  let reading: Promise<void> | undefined;
  const read = async () => {
    try {
      const next = await load(path);
      if (stopped) return;
      if (next.size !== lists.size || next.source !== lists.source) {
        log.info("text_check.lists_loaded", { count: next.size });
      }
      lists = next;
    } catch (error) {
      if (!stopped) log.warn("text_check.lists_kept", { kind: error instanceof Error ? error.name : "thrown" });
    }
  };
  // One read at a time, so an older one never replaces what a newer one found.
  const reload = async () => {
    if (stopped) return;
    reading ??= read().finally(() => (reading = undefined));
    await reading;
  };
  const timer = setInterval(() => void reload(), everyMs);
  timer.unref();
  return {
    current: () => lists,
    reload,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
