// Fakes for search and link previews.
import type { InternalApiDeps } from "../internal-api.ts";
import { unused } from "./unused.ts";

export const searchDefaults = {
  searchWeb: unused("searchWeb"),
  searchCapabilities: unused("searchCapabilities"),
  searchMedia: unused("searchMedia"),
  searchPeople: unused("searchPeople"),
  linkPreview: unused("linkPreview"),
} satisfies Partial<InternalApiDeps>;
