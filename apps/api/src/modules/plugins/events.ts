// The events about a member that Core runs their plugins for, one background job each (modules/plugins/plugin-events.ts).
import { type EventName, isEvent } from "@unset-sh/plugin-contract";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import type { HeldInstallations } from "./broker.ts";

/** One event of one member's for one of their plugins. */
export type Occurrence = {
  readonly did: Did;
  readonly plugin: string;
  readonly event: EventName;
  /** When it happened, as the event's lexicon tells the plugin. */
  readonly at: string;
  /** The installation it was raised for (HeldInstallation): one saved or made since never gets it. */
  readonly version: string;
  /** The plugin's package and its switch's last change then (Plugins.release): another package never gets it, nor the same one after it was switched off and on. */
  readonly release: string;
};

/** The occurrence as its job carries it: identifiers only, read back with `parseOccurrence`. */
export const occurrenceId = ({ did, plugin, event, at, version, release }: Occurrence): string =>
  `${event}/${at}/${plugin}/${version}/${release}/${did}`;

/** The id without its time: events that differ in nothing else tell a plugin the same, that something changed. */
export const sameChange = (id: string): string => {
  const [event, , ...installation] = id.split("/");
  return [event, ...installation].join("/");
};

const NAME = /^[a-z][a-z0-9-]{1,39}$/;
const VERSION = /^[\w.-]{1,64}$/;
const RELEASE = /^[\w-]{1,64}\.\d{1,10}$/;
const isInstant = (text: string): boolean => {
  const time = Date.parse(text);
  return !Number.isNaN(time) && new Date(time).toISOString() === text;
};

/** The occurrence an id names; null when it names none this build knows, as after its event was withdrawn. */
export function parseOccurrence(id: string): Occurrence | null {
  const [event = "", at = "", plugin = "", version = "", release = "", member = "", ...rest] = id.split("/");
  const did = parseDid(member);
  if (did === null || rest.length > 0 || !isEvent(event) || !isInstant(at)) return null;
  if (!NAME.test(plugin) || !VERSION.test(version) || !RELEASE.test(release)) return null;
  return { did, plugin, event, at, version, release };
}

/**
 * Asks for a run for each of the member's enabled installations that holds `event`, which happened at `at`, unless the
 * plugin is offered no more or switched off. Throws when the store cannot answer, or when the queue did not take one,
 * but then only once the others are queued or refused, so nothing goes on after it. Whether each run may go ahead is
 * decided when it starts (Plugins.runEvent).
 */
export async function raiseFor(
  ports: {
    readonly installations: HeldInstallations;
    /** Plugins.release: null when the plugin may run for nobody. */
    readonly release: (plugin: string) => Promise<string | null>;
    readonly enqueue: (id: string) => Promise<void>;
  },
  did: Did,
  event: EventName,
  at: string,
): Promise<void> {
  const holding = [...(await ports.installations.held(did))].filter(
    ([, state]) => state.enabled && state.operations.includes(event),
  );
  const asked = await Promise.allSettled(
    holding.map(async ([plugin, { version }]) => {
      const release = await ports.release(plugin);
      if (release !== null) await ports.enqueue(occurrenceId({ did, plugin, event, at, version, release }));
    }),
  );
  const refused = asked.find((each) => each.status === "rejected");
  if (refused !== undefined) throw refused.reason;
}
