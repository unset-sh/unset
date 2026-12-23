import { readFileSync } from "node:fs";
import { isIP } from "node:net";

export const used = [readFileSync, isIP];
