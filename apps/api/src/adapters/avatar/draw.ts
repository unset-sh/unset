// The profile domain's drawing port (domains/profile/generated-avatar.ts `AvatarPorts.draw`): the member's
// ascii-framed-v1 avatar from their DID (@unset-sh/avatar `avatarFor` and `glyphsOf`), drawn as a 512 x 512 PNG in each
// shape and theme by @unset-sh/rendering's `renderAvatar`, which never throws and returns a reason instead. Only this
// folder imports either package (.dependency-cruiser.cjs `avatar-home`).
//
// Rendering is loaded on first use, not at start-up: it reads brand and font files when it loads, and a missing one
// must cost the member their avatar (draw_failed), not stop the API (a provider failure stays contained).
import { avatarFor, glyphsOf } from "@unset-sh/avatar";
import type { AvatarPorts } from "../../domains/profile/generated-avatar.ts";

type Shape = "circle" | "square";
type Theme = "dark" | "light";

export const drawAvatar: AvatarPorts["draw"] = async (did) => {
  const rendering = await import("@unset-sh/rendering").catch(() => null);
  if (rendering === null) return null;
  const { renderAvatar } = rendering;
  const avatar = avatarFor(did);
  const draw = async (shape: Shape, theme: Theme): Promise<Uint8Array | null> => {
    const drawn = await renderAvatar({ ink: avatar.ink, shape, glyphs: glyphsOf(avatar, shape) }, { theme });
    return drawn.ok ? drawn.png : null;
  };
  const circleDark = await draw("circle", "dark");
  const circleLight = await draw("circle", "light");
  const squareDark = await draw("square", "dark");
  const squareLight = await draw("square", "light");
  if (!circleDark || !circleLight || !squareDark || !squareLight) return null;
  return { circleDark, circleLight, squareDark, squareLight };
};
