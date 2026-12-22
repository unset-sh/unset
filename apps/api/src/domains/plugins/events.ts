// The events about a member that Core runs their plugins for, one background job each (server/jobs/plugin-events.ts).
import { type EventName, isEvent } from "@unset-sh/plugin-contract";
import { type Did, parseDid } from "../identity/index.ts";
import type { InstallationStore } from "./index.ts";

/** One event of one member's for one of their plugins. */
export type Occurrence = {
  readonly did: Did;
  readonly plugin: string;
  readonly event: EventName;
  /** When it happened, as the event's lexicon tells the plugin. */
  readonly at: string;
};

/** The occurrence as its job carries it: identifiers only, read back with `parseOccurrence`. */
export const occurrenceId = ({ did, plugin, event, at }: Occurrence): string => `${event}/${at}/${plugin}/${did}`;

const NAME = /^[a-z][a-z0-9-]{1,39}$/;
const isInstant = (text: string): boolean => {
  const time = Date.parse(text);
  return !Number.isNaN(time) && new Date(time).toISOString() === text;
};

/** The occurrence an id names; null when it names none this build knows, as after its event was withdrawn. */
export function parseOccurrence(id: string): Occurrence | null {
  const [event = "", at = "", plugin = "", member = "", ...rest] = id.split("/");
  const did = parseDid(member);
  if (did === null || rest.length > 0 || !isEvent(event) || !NAME.test(plugin) || !isInstant(at)) return null;
  return { did, plugin, event, at };
}

/**
 * Asks for a run for each of the member's enabled installations that holds `event`, which happened at `at`. Throws when
 * the store cannot answer or the queue did not take one. Whether each run may go ahead is decided when it starts
 * (Plugins.runEvent).
 */
export async function raiseFor(
  ports: {
    readonly installations: Pick<InstallationStore, "list">;
    readonly enqueue: (id: string) => Promise<void>;
  },
  did: Did,
  event: EventName,
  at: string,
): Promise<void> {
  const holding = [...(await ports.installations.list(did))].filter(
    ([, state]) => state.enabled && state.operations.includes(event),
  );
  await Promise.all(holding.map(([plugin]) => ports.enqueue(occurrenceId({ did, plugin, event, at }))));
}
