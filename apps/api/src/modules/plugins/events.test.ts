import { expect, test } from "bun:test";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { occurrenceId, parseOccurrence, raiseFor, sameChange } from "./events.ts";
import type { HeldInstallation } from "./broker.ts";

const ALICE = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const OTHER = parseDid("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb") as Did;
const PROFILE = "sh.unset.plugin.event.profileChanged";
const AT = "2026-12-08T01:02:03.000Z";

test("an event about a member asks for one run for each enabled installation that holds it, unless its plugin is off for everyone", async () => {
  const installed = new Map<string, HeldInstallation>([
    ["notes", { enabled: true, operations: [PROFILE], version: "7.5" }],
    ["off", { enabled: false, operations: [PROFILE], version: "1" }],
    ["stopped", { enabled: true, operations: [PROFILE], version: "1" }],
    ["quiet", { enabled: true, operations: ["sh.unset.plugin.notify"], version: "1" }],
  ]);
  const asked: string[] = [];
  const ports = {
    installations: { held: async () => installed },
    release: async (plugin: string) => (plugin === "stopped" ? null : "abc.2"),
    enqueue: async (id: string) => void asked.push(id),
  };
  await raiseFor(ports, ALICE, PROFILE, AT);
  expect(asked.map(parseOccurrence)).toEqual([
    { did: ALICE, plugin: "notes", event: PROFILE, at: AT, version: "7.5", release: "abc.2" },
  ]);
});

test("an event that could not be queued for one plugin is reported only once the others are queued", async () => {
  const held: HeldInstallation = { enabled: true, operations: [PROFILE], version: "1" };
  const slow = Promise.withResolvers<void>();
  const queued: string[] = [];
  const ports = {
    installations: {
      held: async () =>
        new Map([
          ["refused", held],
          ["slow", held],
        ]),
    },
    release: async () => "abc.2",
    enqueue: async (id: string) => {
      if (parseOccurrence(id)?.plugin === "refused") throw new Error("queue away");
      await slow.promise;
      queued.push(id);
    },
  };
  let ended = false;
  const raised = raiseFor(ports, ALICE, PROFILE, AT).finally(() => (ended = true));
  raised.catch(() => undefined);
  await Bun.sleep(20);
  expect(ended).toBe(false);
  slow.resolve();
  expect(await raised.catch((error: unknown) => error)).toEqual(new Error("queue away"));
  expect(queued.map((id) => parseOccurrence(id)?.plugin)).toEqual(["slow"]);
});

test("two saves are the same change for one installation, and for no other", () => {
  const event = { did: ALICE, plugin: "notes", event: PROFILE, at: AT, version: "7.5", release: "abc.2" } as const;
  const same = sameChange(occurrenceId(event));
  expect(sameChange(occurrenceId({ ...event, at: "2026-12-08T09:09:09.000Z" }))).toBe(same);
  for (const other of [{ plugin: "feed" }, { version: "7.6" }, { release: "abc.3" }, { did: OTHER }])
    expect(sameChange(occurrenceId({ ...event, ...other }))).not.toBe(same);
});

test.each([
  "",
  `${PROFILE}/${AT}/notes/7.5/abc.2`,
  `${PROFILE}/${AT}/notes/7.5/${ALICE}`,
  `${PROFILE}/${AT}/notes/7.5/abc/${ALICE}`,
  `${PROFILE}/${AT}/notes/${ALICE}`,
  `${PROFILE}/${AT}/notes/a b/abc.2/${ALICE}`,
  `${PROFILE}/${AT}/notes/7.5/abc.2/${ALICE}/more`,
  `${PROFILE}/${AT}/notes/7.5/abc.2/alice`,
  `${PROFILE}/${AT}/No Notes/7.5/abc.2/${ALICE}`,
  `${PROFILE}/yesterday/notes/7.5/abc.2/${ALICE}`,
  `sh.unset.plugin.notify/${AT}/notes/7.5/abc.2/${ALICE}`,
  `sh.unset.plugin.event.gone/${AT}/notes/7.5/abc.2/${ALICE}`,
])("an id that names no event of a member's is none: %p", (id) => {
  expect(parseOccurrence(id)).toBeNull();
});
