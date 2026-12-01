// The profile domain's drawing port (domains/profile/generated-avatar.ts `AvatarPorts.draw`): the member's
// ascii-framed-v1 avatar from their DID (@unset-sh/avatar `avatarFor` and `glyphsOf`), drawn as a 512 x 512 PNG in each
// shape and theme by @unset-sh/rendering's `renderAvatar`, which never throws and returns a reason instead. Only this
// folder imports either package (.dependency-cruiser.cjs `avatar-home`).
import { avatarFor, glyphsOf } from "@unset-sh/avatar";
import { renderAvatar } from "@unset-sh/rendering";
import type { AvatarPorts } from "../../domains/profile/generated-avatar.ts";

type Shape = "circle" | "square";
type Theme = "dark" | "light";

export const drawAvatar: AvatarPorts["draw"] = async (did) => {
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
