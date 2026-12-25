// Why a community's pictures do not draw, when it is that this member's sign-in does not let unset ask for them. An
// <img> cannot read why it failed, so once one has, its address is asked again and the answer's code read. Nothing is
// asked before a picture failed, each address is asked once, and a page asks for MOST in all, one after the other.
import { createContext } from "svelte";

/** More than one, since the first that failed may be missing, or its server away, while the others need the sign-in. */
export const MOST = 3;

export type PicturesSignIn = {
  /** Whether a picture's own answer said so. */
  readonly needed: boolean;
  /** Tells the page that the picture at `src` could not be drawn. */
  readonly failed: (src: string) => void;
};

const [get, set, has] = createContext<PicturesSignIn>();
export const setPicturesSignIn = set;
/** The page's, or undefined where pictures need no such sign-in: a member's own page, or a visitor. */
export const picturesSignIn = (): PicturesSignIn | undefined => (has() ? get() : undefined);

/** Calls `needed` once the answer for a picture that failed says that a fresh sign-in would show it. */
export function askWhy(needed: () => void, send: typeof fetch = fetch): (src: string) => void {
  const asked = new Set<string>();
  let turn = Promise.resolve();
  let known = false;
  return (src) => {
    if (known || asked.has(src) || asked.size === MOST) return;
    asked.add(src);
    turn = turn.then(async () => {
      if (known || !(await saysSignIn(src, send))) return;
      known = true;
      needed();
    });
  };
}

async function saysSignIn(src: string, send: typeof fetch): Promise<boolean> {
  try {
    const answer = await send(src, { redirect: "manual" });
    if (answer.status === 403) return (await answer.text()).trim() === "community.pictures_sign_in_again";
    await answer.body?.cancel();
    return false;
  } catch {
    // No answer says nothing about the sign-in; the picture keeps its placeholder.
    return false;
  }
}
