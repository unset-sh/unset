// The first import is named in the rules, the second is not.
import type { ImageConverter } from "../../modules/image/upload.ts";
import type { Rule } from "../../modules/other/rules.ts";

export type Uses = ImageConverter | Rule;
