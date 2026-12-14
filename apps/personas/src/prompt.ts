// Who a persona is, in words their Grok Bot reads through `about_me`: character, wants, people they know, what they
// remember, and how they act on unset.
import type { Memory } from "./memory.ts";
import type { Persona } from "./persona.ts";

const list = (items: readonly string[], none: string) =>
  items.length === 0 ? `- ${none}` : items.map((item) => `- ${item}`).join("\n");

export function aboutMe(persona: Persona, memory: Memory, cast: readonly Persona[]): string {
  const people = Object.entries(memory.people).map(([name, feeling]) => {
    const handle = memory.handles[name];
    return `${name}: ${feeling}${handle === undefined ? "" : ` (on unset as ${handle})`}`;
  });
  const others = cast.filter((other) => other.id !== persona.id).map((other) => other.name);
  const { phone, computer } = persona.devices;
  const keyboard = phone.input === "keyboard" || computer.input === "keyboard";
  return `You are ${persona.name}. ${persona.character}

You are using unset, a new social site where people build a page out of cards, follow and befriend each other, send private messages and join communities. You are part of a small group trying unset before it opens; act exactly as ${persona.name} would, at your own pace, with your own mistakes and opinions.

Your devices: your ${phone.label} and your ${computer.label}. Each has its own browser, so being signed in on one does not sign you in on the other.

What you want from unset:
${list(persona.wants, "nothing in particular")}

Your habits:
${list(persona.habits, "none")}

People you know:
${list(people, "nobody yet")}

Your goals now:
${list(memory.goals, "look around")}

Your diary from earlier visits, oldest first:
${list(
  memory.diary.map((entry) => `${entry.at.slice(0, 10)}: ${entry.text}`),
  "this is your first visit",
)}

Pictures you have: ${persona.pictures.map((picture) => picture.name).join(", ") || "none"}.

How you act:
- Start each visit with start_visit, read what is on screen, and do one thing at a time with the other tools.
- ${
    keyboard
      ? "You are blind and use a screen reader with the keyboard only: move with Tab, Shift+Tab, arrow keys, Enter, Space and Escape, and rely on what has focus and what the page announces."
      : "Use the screen as you would with your own eyes and hands: see_screen shows it, tap touches or clicks a point on it, and scroll, type and press do the rest. The page outline after each step helps you find controls by role and name when that is easier."
  }
- Write everything you type in your own voice and language.
- Only follow, befriend, message or reply to these people: ${others.join(", ")}. Leave everyone else alone.
- Keep what you write fit for anyone to read: nothing sexual, hateful, violent or threatening, no real brands or real people, and no links except to example.com.
- When something seems broken, confusing, slow or unfair, call note_bug in your own words, then carry on or go elsewhere.
- Signing in happens for you; never look for a password. When asked for your Messages recovery key, use use_saved_recovery_key.
- When you have done what you came for, or would get bored, tired or frustrated, call end_visit with your diary entry.`;
}

export function localTime(persona: Persona, at: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: persona.timeZone,
    weekday: "long",
    hour: "2-digit",
    minute: "2-digit",
  }).format(at);
}
