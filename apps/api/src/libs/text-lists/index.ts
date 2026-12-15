// The known-abuse lists as a JSON file the operator places (shape: domains/text-safety/lists.ts `listsFrom`), read at
// start and again on an interval, so a new list from its source needs no restart. A file that will not load refuses
// the start; a later bad copy keeps the lists already loaded.
import { readFile } from "node:fs/promises";
import { listsFrom, type SafetyLists } from "../../domains/text-safety/lists.ts";
import type { Logger } from "../../shared/log/index.ts";

export async function loadListFile(path: string): Promise<SafetyLists> {
  const lists = listsFrom(JSON.parse(await readFile(path, "utf8")));
  if (lists === undefined) throw new Error("the text safety list file is out of shape");
  return lists;
}

export type WatchedLists = {
  readonly current: () => SafetyLists;
  readonly reload: () => Promise<void>;
  readonly stop: () => void;
};

export async function watchListFile(path: string, log: Logger, everyMs: number): Promise<WatchedLists> {
  let lists = await loadListFile(path);
  log.info("text_check.lists_loaded", { count: lists.size });
  const reload = async () => {
    try {
      const next = await loadListFile(path);
      if (next.size !== lists.size || next.source !== lists.source) {
        log.info("text_check.lists_loaded", { count: next.size });
      }
      lists = next;
    } catch (error) {
      log.warn("text_check.lists_kept", { kind: error instanceof Error ? error.name : "thrown" });
    }
  };
  const timer = setInterval(() => void reload(), everyMs);
  timer.unref();
  return { current: () => lists, reload, stop: () => clearInterval(timer) };
}
