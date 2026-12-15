import { first } from "./value-first.ts";

export const second = (): number => first() - 1;
