import { expect, test } from "bun:test";
import { type Did, parseDid } from "../identity/index.ts";
import { parseOccurrence, raiseFor } from "./events.ts";
import type { InstallationState } from "./index.ts";

const ALICE = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const PROFILE = "sh.unset.plugin.event.profileChanged";
const AT = "2026-12-08T01:02:03.000Z";

test("an event about a member asks for one run for each enabled installation that holds it", async () => {
  const installed = new Map<string, InstallationState>([
    ["notes", { enabled: true, operations: [PROFILE] }],
    ["off", { enabled: false, operations: [PROFILE] }],
    ["quiet", { enabled: true, operations: ["sh.unset.plugin.notify"] }],
  ]);
  const asked: string[] = [];
  const ports = {
    installations: { list: async () => installed },
    enqueue: async (id: string) => void asked.push(id),
  };
  await raiseFor(ports, ALICE, PROFILE, AT);
  expect(asked.map(parseOccurrence)).toEqual([{ did: ALICE, plugin: "notes", event: PROFILE, at: AT }]);
});

test.each([
  "",
  `${PROFILE}/${AT}/notes`,
  `${PROFILE}/${AT}/notes/${ALICE}/more`,
  `${PROFILE}/${AT}/notes/alice`,
  `${PROFILE}/${AT}/No Notes/${ALICE}`,
  `${PROFILE}/yesterday/notes/${ALICE}`,
  `sh.unset.plugin.notify/${AT}/notes/${ALICE}`,
  `sh.unset.plugin.event.gone/${AT}/notes/${ALICE}`,
])("an id that names no event of a member's is none: %p", (id) => {
  expect(parseOccurrence(id)).toBeNull();
});
