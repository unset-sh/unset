// Home's "Get started" card: a member's first few steps on their page, each ticked from what they saved. A step that
// could not be read is left out, and the card goes once every step shown is done.

export type StarterId = "picture" | "about" | "card";
export type Starter = Readonly<{ id: StarterId; title: string; hint: string; done: boolean }>;

type Own = Readonly<{ avatar?: string; description?: string }>;

export function starters(read: { profile: Own | null; cards: number | null }): readonly Starter[] | null {
  const { profile, cards } = read;
  const shown: Starter[] = [];
  if (profile !== null) {
    shown.push(
      { id: "picture", title: "Add a picture", hint: "So people know it's you", done: profile.avatar !== undefined },
      {
        id: "about",
        title: "Write a line about yourself",
        hint: "A few words under your name",
        done: (profile.description ?? "").trim() !== "",
      },
    );
  }
  if (cards !== null) {
    shown.push({
      id: "card",
      title: "Put a first card on your page",
      hint: "Words, a picture or a link",
      done: cards > 0,
    });
  }
  return shown.length === 0 || shown.every((step) => step.done) ? null : shown;
}
