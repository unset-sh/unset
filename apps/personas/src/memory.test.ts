import { expect, test } from "bun:test";
import { DIARY_KEPT, firstMemory, placeOf, remember, sawPlaces } from "./memory.ts";
import type { Persona } from "./persona.ts";

const base = {
  handle: "x",
  timeZone: "UTC",
  locale: "en",
  devices: {
    phone: {
      label: "phone",
      input: "pointer",
      viewport: { width: 1, height: 1 },
      mobile: true,
      colorScheme: "light",
      zoom: 100,
    },
    computer: {
      label: "laptop",
      input: "pointer",
      viewport: { width: 1, height: 1 },
      mobile: false,
      colorScheme: "light",
      zoom: 100,
    },
  },
  windows: [],
  skipRate: 0,
  maxSteps: 1,
  character: "",
  habits: [],
  pictures: [],
} as const;
const maya: Persona = {
  ...base,
  id: "maya",
  name: "Maya",
  wants: ["sell mugs"],
  knows: [{ persona: "theo", tie: "friend" }],
};
const theo: Persona = {
  ...base,
  id: "theo",
  name: "Theo",
  wants: [],
  knows: [],
};

test("a first memory knows the persona's ties by name and starts from their wants", () => {
  const memory = firstMemory(maya, [maya, theo]);
  expect(memory.people).toEqual({ Theo: "friend" });
  expect(memory.goals).toEqual(["sell mugs"]);
});

test("remembering merges people and handles, replaces goals, and keeps only the last diary entries", () => {
  let memory = firstMemory(maya, [maya, theo]);
  for (let i = 0; i < DIARY_KEPT + 2; i += 1)
    memory = remember(memory, { diary: `day ${i}`, people: [], handles: [], goals: [] }, new Date(i));
  memory = remember(
    memory,
    {
      diary: "met Kenji",
      people: [{ name: "Kenji", feeling: "fun" }],
      handles: [{ name: "Kenji", handle: "kenji.staging.unset.ac" }],
      goals: ["join Kenji's community"],
    },
    new Date(99),
  );
  expect(memory.people).toEqual({ Theo: "friend", Kenji: "fun" });
  expect(memory.handles).toEqual({ Kenji: "kenji.staging.unset.ac" });
  expect(memory.goals).toEqual(["join Kenji's community"]);
  expect(memory.diary).toHaveLength(DIARY_KEPT);
  expect(memory.diary.at(-1)?.text).toBe("met Kenji");
});

test("a place is a page's path with handles and ids blurred, so one profile stands for all", () => {
  expect(placeOf("/@maya-okafor.staging.unset.name")).toBe("/@…");
  expect(placeOf("/communities/did:plc:abc123/settings")).toBe("/communities/…/settings");
  expect(placeOf("/me/pictures")).toBe("/me/pictures");
});

test("places seen add up across visits, and open questions replace the old ones when given", () => {
  const first = sawPlaces(firstMemory(maya, [maya, theo]), ["/home", "/me"]);
  const second = remember(
    sawPlaces(first, ["/home", "/explore"]),
    {
      diary: "Looked around.",
      people: [],
      handles: [],
      goals: [],
      questions: ["Can I sell mugs here?"],
    },
    new Date("2026-12-15T10:00:00Z"),
  );
  expect(second.seen).toEqual(["/home", "/me", "/explore"]);
  expect(second.questions).toEqual(["Can I sell mugs here?"]);
  expect(remember(second, { diary: "x", people: [], handles: [], goals: [] }, new Date()).questions).toEqual([
    "Can I sell mugs here?",
  ]);
});
