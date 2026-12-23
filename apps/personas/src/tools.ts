// The actions a persona can take in the browser, as tools their Grok Bot calls, and how each one runs.
import type { Frame, Locator, Page } from "@playwright/test";
import { isOn } from "./guard.ts";
import type { Input } from "./persona.ts";

/** A tool's name, what it does and its arguments as JSON Schema. */
export type ToolSpec = {
  readonly name: string;
  readonly description: string;
  readonly parameters: Readonly<Record<string, unknown>>;
};

const ROLES = [
  "button",
  "link",
  "textbox",
  "searchbox",
  "checkbox",
  "radio",
  "switch",
  "combobox",
  "option",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "slider",
  "spinbutton",
] as const;
type Role = (typeof ROLES)[number];

const target = {
  role: {
    type: "string",
    enum: ROLES,
    description: "The control's role, as the page outline shows it.",
  },
  name: {
    type: "string",
    description: "The control's name, as the page outline shows it.",
  },
  nth: {
    type: "integer",
    minimum: 0,
    description: "Which one, from 0, when several share role and name.",
  },
  inMessages: {
    type: "boolean",
    description: "True when the control is inside the Messages box.",
  },
};
const object = (properties: Record<string, unknown>, required: string[]) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

const SPECS: Readonly<Record<string, ToolSpec>> = {
  click: {
    name: "click",
    description: "Click or tap a control by its role and name.",
    parameters: object(target, ["role", "name"]),
  },
  fill: {
    name: "fill",
    description: "Replace the text in a field, found by its role and name, with your text.",
    parameters: object({ ...target, text: { type: "string" } }, ["role", "name", "text"]),
  },
  choose_file: {
    name: "choose_file",
    description: "Pick one of your pictures in a file chooser or upload field, found by its role and name.",
    parameters: object(
      {
        ...target,
        picture: { type: "string", description: "One of your picture names." },
      },
      ["role", "name", "picture"],
    ),
  },
  press: {
    name: "press",
    description: "Press a key or shortcut, such as Tab, Shift+Tab, Enter, Space, Escape, ArrowDown or ?.",
    parameters: object({ key: { type: "string" } }, ["key"]),
  },
  type: {
    name: "type",
    description: "Type text into whatever has focus.",
    parameters: object({ text: { type: "string" } }, ["text"]),
  },
  open: {
    name: "open",
    description: "Go to an address on unset by its path, such as /home or /settings.",
    parameters: object({ path: { type: "string" } }, ["path"]),
  },
  back: {
    name: "back",
    description: "Go back to the previous page.",
    parameters: object({}, []),
  },
  scroll: {
    name: "scroll",
    description: "Scroll the page up or down by about one screen.",
    parameters: object({ direction: { type: "string", enum: ["up", "down"] } }, ["direction"]),
  },
  wait: {
    name: "wait",
    description: "Wait a few seconds, as when something is loading or you are reading.",
    parameters: object({ seconds: { type: "integer", minimum: 1, maximum: 15 } }, ["seconds"]),
  },
  tap: {
    name: "tap",
    description:
      "Tap (on a phone) or click (on a computer) a point you see on the screen, by its x and y in the latest see_screen picture.",
    parameters: object(
      { x: { type: "integer", minimum: 0 }, y: { type: "integer", minimum: 0 }, long: { type: "boolean" } },
      ["x", "y"],
    ),
  },
  use_saved_recovery_key: {
    name: "use_saved_recovery_key",
    description:
      "Put your saved Messages recovery key into the Messages site's recovery key field, as a password manager would. It works nowhere else.",
    parameters: object({ inMessages: target.inMessages }, []),
  },
};

const POINTER = ["tap", "click", "fill", "choose_file", "press", "type", "open", "back", "scroll", "wait"];
const KEYBOARD = ["press", "type", "open", "back", "wait"];
const ALWAYS = ["use_saved_recovery_key"];

/** Every browser action, whichever input the device has. */
export const ALL_ACTIONS: readonly ToolSpec[] = Object.values(SPECS);

export function toolsFor(input: Input): ToolSpec[] {
  return [...(input === "keyboard" ? KEYBOARD : POINTER), ...ALWAYS].map((name) => SPECS[name] as ToolSpec);
}

export type ActContext = {
  readonly page: Page;
  readonly input: Input;
  readonly web: URL;
  /** The Messages site, the only one the saved recovery key is for. */
  readonly chat: URL;
  /** The frame of the Messages box, when one is open. */
  readonly messages: () => Frame | null;
  readonly recoveryKey: () => string | null;
  readonly picture: (name: string) => string | null;
  /** A phone's touch screen rather than a mouse. */
  readonly touch: boolean;
};

const ACTION_TIMEOUT = 5_000;

export type Args = Readonly<Record<string, unknown>>;
const text = (args: Args, key: string): string | null => (typeof args[key] === "string" ? args[key] : null);

function locate(context: ActContext, args: Args): Locator | string {
  const role = text(args, "role");
  const name = text(args, "name");
  if (role === null || !(ROLES as readonly string[]).includes(role)) return `unknown role ${String(role)}`;
  if (name === null) return "a name is needed";
  const scope = args["inMessages"] === true ? context.messages() : context.page.mainFrame();
  if (scope === null) return "the Messages box is not open";
  const nth = typeof args["nth"] === "number" ? args["nth"] : 0;
  return scope.getByRole(role as Role, { name }).nth(nth);
}

const failed = (error: unknown) =>
  `failed: ${error instanceof Error ? (error.message.split("\n")[0] ?? error.name) : "unknown"}`;

/** At 40 ms a key, about 20 seconds of typing. */
const MAX_TYPED = 500;

/** Runs one action. One the device does not allow, or one that fails, comes back as a result to read. */
export async function act(context: ActContext, name: string, args: Args): Promise<string> {
  if (!toolsFor(context.input).some((tool) => tool.name === name))
    return `${name} is not something you can do on this device`;
  const { page } = context;
  try {
    switch (name) {
      case "click":
      case "fill":
      case "choose_file": {
        const found = locate(context, args);
        if (typeof found === "string") return found;
        if (name === "click") await found.click({ timeout: ACTION_TIMEOUT });
        else if (name === "fill")
          await found.fill(text(args, "text") ?? "", {
            timeout: ACTION_TIMEOUT,
          });
        else {
          const path = context.picture(text(args, "picture") ?? "");
          if (path === null) return "you have no picture by that name";
          const [chooser] = await Promise.all([
            page.waitForEvent("filechooser", { timeout: ACTION_TIMEOUT }),
            found.click({ timeout: ACTION_TIMEOUT }),
          ]);
          await chooser.setFiles(path);
        }
        return "ok";
      }
      case "tap": {
        const { x, y } = args;
        const size = page.viewportSize();
        if (typeof x !== "number" || typeof y !== "number" || size === null || x >= size.width || y >= size.height)
          return "that point is off the screen";
        if (args["long"] === true) {
          await page.mouse.move(x, y);
          await page.mouse.down();
          await page.waitForTimeout(700);
          await page.mouse.up();
        } else if (context.touch) await page.touchscreen.tap(x, y);
        else await page.mouse.click(x, y);
        return "ok";
      }
      case "press":
        await page.keyboard.press(text(args, "key") ?? "");
        return "ok";
      case "type": {
        const typed = text(args, "text") ?? "";
        if (typed.length > MAX_TYPED) return "that is more than you would type at once";
        await page.keyboard.type(typed, { delay: 40 });
        return "ok";
      }
      case "open": {
        const path = text(args, "path") ?? "";
        // Resolved first: a browser reads a backslash, a tab or a line break its own way.
        const to = path.startsWith("/") ? URL.parse(path, context.web) : null;
        if (to === null || to.origin !== context.web.origin) return "use a path such as /home";
        await page.goto(to.href);
        return "ok";
      }
      case "back":
        await page.goBack();
        return "ok";
      case "scroll":
        await page.mouse.wheel(0, text(args, "direction") === "up" ? -700 : 700);
        return "ok";
      case "wait": {
        const seconds = Math.min(15, Math.max(1, typeof args["seconds"] === "number" ? args["seconds"] : 2));
        await page.waitForTimeout(seconds * 1000);
        return "ok";
      }
      case "use_saved_recovery_key": {
        const key = context.recoveryKey();
        if (key === null) return "you have no saved recovery key";
        const scope = args["inMessages"] === true ? context.messages() : page.mainFrame();
        if (scope === null) return "the Messages box is not open";
        if (!isOn(scope, context.chat)) return "this is not the Messages site, so your recovery key stays put";
        await scope
          .getByLabel(/recovery key/i)
          .first()
          .fill(key, { timeout: ACTION_TIMEOUT });
        return "ok";
      }
      default:
        return `${name} is not something you can do`;
    }
  } catch (error) {
    return failed(error);
  }
}
