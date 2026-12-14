// The tester's MCP server: the tools a persona's Grok Bot uses to visit unset from this container's phone or computer.
// One visit is open at a time; a bearer token only this persona's Bot holds guards every call.
import { createHash, timingSafeEqual } from "node:crypto";
import {
  type CallToolResult,
  createMcpHandler,
  fromJsonSchema,
  type JsonSchemaType,
  McpServer,
} from "@modelcontextprotocol/server";
import { askedQuestion, loadMemory, type Memory, type Reflection, remember, saveMemory, sawPlaces } from "./memory.ts";
import type { DeviceKind, Persona } from "./persona.ts";
import { aboutMe, localTime, moodOf } from "./prompt.ts";
import { recordThought, THOUGHTS, type ThoughtKind } from "./reports.ts";
import { deviceFor, visitMinutes } from "./schedule.ts";
import { ALL_ACTIONS, type Args } from "./tools.ts";
import { loadSecrets } from "./vault.ts";
import { openVisit, type Visit, type VisitDeps } from "./visit.ts";

type Event = "visit.start" | "visit.done" | "mcp.refused" | "mcp.failed";

export type TesterDeps = VisitDeps & {
  readonly persona: Persona;
  readonly cast: readonly Persona[];
  readonly token: string;
  readonly random: () => number;
  readonly events: (event: Event, fields: { job: string; count?: number; reason?: string }) => void;
};

const said = (text: string, isError = false): CallToolResult => ({
  content: [{ type: "text", text }],
  ...(isError ? { isError: true } : {}),
});

const shape = (properties: Record<string, unknown>, required: string[]) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const object = (properties: Record<string, unknown>, required: string[]) =>
  fromJsonSchema<Args>(shape(properties, required) as JsonSchemaType);

const words = (description: string) => ({ type: "string", description });
const END = object(
  {
    reason: words("Why you are leaving, in a few words."),
    diary: words("Your diary entry for this visit: at most 150 words, in your own voice and language."),
    people: {
      type: "array",
      description: "People whose relationship to you changed or began, and how you feel about them now.",
      items: shape({ name: { type: "string" }, feeling: { type: "string" } }, ["name", "feeling"]),
    },
    handles: {
      type: "array",
      description: "Handles you learned for people, such as name.staging.unset.ac.",
      items: shape({ name: { type: "string" }, handle: { type: "string" } }, ["name", "handle"]),
    },
    goals: { type: "array", items: { type: "string" }, description: "What you might do on your next visits." },
    questions: {
      type: "array",
      items: { type: "string" },
      description: "Questions about unset you still have. Leave out to keep the ones you had.",
    },
  },
  ["reason", "diary"],
);

const pairs = <K extends string>(value: unknown, a: K, b: K) =>
  (Array.isArray(value) ? value : []).flatMap((item: unknown) => {
    const record = (item ?? {}) as Record<string, unknown>;
    return typeof record[a] === "string" && typeof record[b] === "string"
      ? [{ [a]: record[a], [b]: record[b] } as Record<K, string>]
      : [];
  });

const same = (given: string, expected: string) => {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
};

/** share_thought calls one visit, or the time between two, may make. */
export const MAX_THOUGHTS = 12;

/** Runs the work it is given one piece after another, whether or not an earlier piece failed. */
function oneAtATime() {
  let queue: Promise<unknown> = Promise.resolve();
  return <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => {});
    return next;
  };
}

export function createTester(deps: TesterDeps) {
  const { persona } = deps;
  let open: { visit: Visit; deadline: number; timer: ReturnType<typeof setTimeout> } | null = null;
  let diaryDue = false;
  let thoughts = 0;
  /** Tool calls run one after another, as one person's hands would. */
  const serial = oneAtATime();
  /** Memory changes run one after another, so a visit's timer and a tool never overwrite each other's change. */
  const inMemoryOrder = oneAtATime();
  const changeMemory = (change: (memory: Memory) => Memory): Promise<void> =>
    inMemoryOrder(async () =>
      saveMemory(deps.stateDir, persona.id, change(await loadMemory(deps.stateDir, persona, deps.cast))),
    );

  /** Closes the browser; the visit's diary stays due until end_visit writes it. */
  async function close(reason: string): Promise<void> {
    const current = open;
    if (current === null) return;
    open = null;
    diaryDue = true;
    clearTimeout(current.timer);
    await current.visit.close();
    await changeMemory((memory) => sawPlaces(memory, current.visit.places));
    deps.events("visit.done", {
      job: `${persona.id}-${current.visit.device}`,
      count: current.visit.steps.length,
      reason,
    });
  }

  async function writeDiary(reflection: Reflection): Promise<void> {
    await changeMemory((memory) => remember(memory, reflection, deps.now()));
    diaryDue = false;
  }

  /** The open visit, or why there is none to act in; a visit past its time or step limit closes here. */
  async function current(): Promise<Visit | string> {
    if (open === null) return "No visit is open. Call start_visit first.";
    if (deps.now().getTime() >= open.deadline) {
      await close("ran out of time");
      return "Your time for this visit is up, so unset is closed. Call end_visit to write your diary, or start_visit next time.";
    }
    if (open.visit.steps.length >= persona.maxSteps) {
      await close("used all its actions");
      return "You have done as much as you would in one visit, so unset is closed. Call end_visit to write your diary.";
    }
    return open.visit;
  }

  async function start(device: DeviceKind | undefined): Promise<CallToolResult> {
    await close("started another visit");
    diaryDue = false;
    thoughts = 0;
    const secrets = await loadSecrets(deps.stateDir, persona.id);
    if (secrets === null) return said("This tester has no account on staging yet.", true);
    const kind = device ?? deviceFor(persona, deps.now(), deps.random);
    const visit = await openVisit(persona, secrets, kind, deps);
    const minutes = visitMinutes(persona, deps.now());
    const timer = setTimeout(() => void close("ran out of time"), minutes * 60_000);
    timer.unref();
    open = { visit, deadline: deps.now().getTime() + minutes * 60_000, timer };
    deps.events("visit.start", { job: `${persona.id}-${kind}` });
    const label = persona.devices[kind].label;
    return said(
      `You picked up your ${label}. It is ${localTime(persona, deps.now())} where you are, and you have about ${minutes} minutes and ${persona.maxSteps} actions. ${moodOf(deps.random)}\n\n${await visit.look()}`,
    );
  }

  function server(): McpServer {
    const mcp = new McpServer({ name: `unset-tester-${persona.id}`, version: "0.1.0" });
    mcp.registerTool(
      "about_me",
      { description: "Who you are, the people you know and what you remember. Read it before each visit." },
      async () => said(aboutMe(persona, await loadMemory(deps.stateDir, persona, deps.cast), deps.cast)),
    );
    mcp.registerTool(
      "start_visit",
      {
        description: "Open unset on your phone or computer. Leave device out to pick the one you would use now.",
        inputSchema: object({ device: { type: "string", enum: ["phone", "computer"] } }, []),
      },
      (args) => serial(() => start(args["device"] as DeviceKind | undefined)),
    );
    mcp.registerTool("look", { description: "Read what is on screen now." }, () =>
      serial(async () => {
        const visit = await current();
        return typeof visit === "string" ? said(visit, true) : said(await visit.look());
      }),
    );
    mcp.registerTool(
      "see_screen",
      {
        description:
          "See the screen as a picture, the way your eyes would. Tap points on it with tap; x and y count from its top left.",
      },
      () =>
        serial(async (): Promise<CallToolResult> => {
          const visit = await current();
          if (typeof visit === "string") return said(visit, true);
          const seen = await visit.see();
          if (typeof seen === "string") return said(seen);
          return {
            content: [
              { type: "image", data: seen.picture.toString("base64"), mimeType: "image/jpeg" },
              { type: "text", text: `The screen is ${seen.width} wide and ${seen.height} tall.` },
            ],
          };
        }),
    );
    for (const action of ALL_ACTIONS)
      mcp.registerTool(
        action.name,
        {
          description: `${action.description} Answers with how it went and what is on screen after.`,
          inputSchema: fromJsonSchema<Args>(action.parameters as JsonSchemaType),
        },
        (args) =>
          serial(async () => {
            const visit = await current();
            if (typeof visit === "string") return said(visit, true);
            const result = await visit.act(action.name, args);
            return said(`${result}\n\n${await visit.look()}`);
          }),
      );
    mcp.registerTool(
      "share_thought",
      {
        description:
          "Write down a thought about unset in your own words: a feature you wish for, something missing, a pain point, something confusing, a question, an idea, or something you liked.",
        inputSchema: object(
          { kind: { type: "string", enum: Object.keys(THOUGHTS) }, text: words("Your thought, in a sentence or two.") },
          ["kind", "text"],
        ),
      },
      (args) =>
        serial(async () => {
          if (thoughts >= MAX_THOUGHTS) {
            return said("Your notebook is full for now. Keep the rest in mind for your diary.", true);
          }
          thoughts += 1;
          const kind = args["kind"] as ThoughtKind;
          const text = String(args["text"]).slice(0, 1_000);
          await recordThought(deps.stateDir, {
            at: deps.now().toISOString(),
            persona: persona.id,
            kind,
            path: open === null ? "between visits" : open.visit.path(),
            text,
          });
          if (kind === "question") {
            await changeMemory((memory) => askedQuestion(memory, text));
          }
          return said("Written down.");
        }),
    );
    mcp.registerTool(
      "note_bug",
      {
        description: "Write down something that seems broken, confusing or wrong, in your own words.",
        inputSchema: object(
          { title: words("One line."), what_happened: { type: "string" }, expected: { type: "string" } },
          ["title", "what_happened", "expected"],
        ),
      },
      (args) =>
        serial(async () => {
          const visit = await current();
          if (typeof visit === "string") return said(visit, true);
          await visit.noteBug({
            title: String(args["title"]),
            whatHappened: String(args["what_happened"]),
            expected: String(args["expected"]),
          });
          return said("Noted.");
        }),
    );
    mcp.registerTool(
      "end_visit",
      { description: "Close unset for now and write your diary entry for this visit.", inputSchema: END },
      (args) =>
        serial(async () => {
          if (open === null && !diaryDue) return said("No visit to write about. Call start_visit first.", true);
          const goals = Array.isArray(args["goals"]) ? args["goals"].filter((goal) => typeof goal === "string") : [];
          await close(String(args["reason"]));
          await writeDiary({
            diary: String(args["diary"]).slice(0, 1_500),
            people: pairs(args["people"], "name", "feeling"),
            handles: pairs(args["handles"], "name", "handle"),
            goals,
            ...(Array.isArray(args["questions"])
              ? { questions: args["questions"].filter((question) => typeof question === "string") }
              : {}),
          });
          return said("Closed. See you next time.");
        }),
    );
    return mcp;
  }

  const handler = createMcpHandler(server, {
    onerror: (error) => deps.events("mcp.failed", { job: persona.id, reason: error.name.toLowerCase() }),
  });

  return {
    /** Answers /mcp for a caller with this tester's token; anything else is refused. */
    async fetch(request: Request): Promise<Response> {
      const given = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
      if (given === undefined || !same(given, deps.token)) {
        deps.events("mcp.refused", { job: persona.id, reason: "token" });
        return new Response(null, { status: 401, headers: { "www-authenticate": "Bearer" } });
      }
      return handler.fetch(request);
    },
    close: () => serial(() => close("tester stopped")),
  };
}
