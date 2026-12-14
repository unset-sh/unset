// What a persona is: who they are, how they reach unset, and when they visit. Personas are fictional and live only on staging.

/**
 * One recurring visit: the weekdays (0 Sunday to 6 Saturday) and local time it starts, how long it lasts, and the share
 * of these visits made on the phone rather than the computer.
 */
export type VisitWindow = {
  readonly days: readonly number[];
  readonly at: string;
  readonly minutes: number;
  readonly phone: number;
};

export type DeviceKind = "phone" | "computer";

export type Device = {
  /** What it is, in the persona's words: "Android phone", "work laptop". */
  readonly label: string;
  readonly input: Input;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly mobile: boolean;
  readonly colorScheme: "light" | "dark";
  /** Page zoom in percent, for people who read large. */
  readonly zoom: number;
};

/** `pointer` clicks and fills by name; `keyboard` moves only with keys and typing, as a screen reader user does. */
export type Input = "pointer" | "keyboard";

export type Persona = {
  readonly id: string;
  /** The first label of their handle on staging's PDS. */
  readonly handle: string;
  readonly name: string;
  readonly timeZone: string;
  readonly locale: string;
  /** Everyone has both; each has its own browser, sign-in and passkeys. */
  readonly devices: { readonly phone: Device; readonly computer: Device };
  readonly windows: readonly VisitWindow[];
  /** The share of planned visits they skip, as people do. */
  readonly skipRate: number;
  readonly maxSteps: number;
  /** Who they are and how they write, in the second person. */
  readonly character: string;
  readonly wants: readonly string[];
  readonly habits: readonly string[];
  /** The other personas they know before arriving, by id, and how. */
  readonly knows: readonly { readonly persona: string; readonly tie: string }[];
  /** Pictures they have, on both devices, drawn once from two colours; the name is how they refer to each. */
  readonly pictures: readonly {
    readonly name: string;
    readonly colors: readonly [string, string];
  }[];
};
