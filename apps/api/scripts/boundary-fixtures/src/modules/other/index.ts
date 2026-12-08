import type { Demo } from "../demo/model.ts";
import type { OtherPort } from "./contracts.ts";

export type Other = OtherPort & { readonly demo: typeof Demo };
