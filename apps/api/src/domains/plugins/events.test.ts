import { expect, test } from "bun:test";
import { type Did, parseDid } from "../identity/index.ts";
import { parseOccurrence, raiseFor } from "./events.ts";
import type { HeldInstallation } from "./index.ts";

const ALICE = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const PROFILE = "sh.unset.plugin.event.profileChanged";
const AT = "2026-12-08T01:02:03.000Z";

test("an event about a member asks for one run for each enabled installation that holds it", async () => {
  const installed = new Map<string, HeldInstallation>([
    ["notes", { enabled: true, operations: [PROFILE], version: "7.5" }],
    ["off", { enabled: false, operations: [PROFILE], version: "1" }],
    ["quiet", { enabled: true, operations: ["sh.unset.plugin.notify"], version: "1" }],
  ]);
  const asked: string[] = [];
  const ports = {
    installations: { list: async () => installed, get: async (_: Did, name: string) => installed.get(name) ?? null },
    enqueue: async (id: string) => void asked.push(id),
  };
  await raiseFor(ports, ALICE, PROFILE, AT);
  expect(asked.map(parseOccurrence)).toEqual([{ did: ALICE, plugin: "notes", event: PROFILE, at: AT, version: "7.5" }]);
});

test.each([
  "",
  `${PROFILE}/${AT}/notes/7.5`,
  `${PROFILE}/${AT}/notes/${ALICE}`,
  `${PROFILE}/${AT}/notes/a b/${ALICE}`,
  `${PROFILE}/${AT}/notes/7.5/${ALICE}/more`,
  `${PROFILE}/${AT}/notes/7.5/alice`,
  `${PROFILE}/${AT}/No Notes/7.5/${ALICE}`,
  `${PROFILE}/yesterday/notes/7.5/${ALICE}`,
  `sh.unset.plugin.notify/${AT}/notes/7.5/${ALICE}`,
  `sh.unset.plugin.event.gone/${AT}/notes/7.5/${ALICE}`,
])("an id that names no event of a member's is none: %p", (id) => {
  expect(parseOccurrence(id)).toBeNull();
});
