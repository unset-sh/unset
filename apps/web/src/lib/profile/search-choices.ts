// The Search and AI form on Settings › Privacy, read once into the choices the API takes. A checkbox is on only when it
// sends "on" (an unticked one sends nothing, HTML's "successful controls"); each field may come at most once. The texts
// are passed on as typed: the API trims them and checks their length and characters (PUT /me/discoverability), so the
// rules live in one place.

/** The longest search title and description, in characters (code points), as the API checks them. */
export const SEARCH_TEXT_LIMITS = { title: 70, description: 200 } as const;

export type SearchForm = {
  readonly searchEngines: boolean;
  readonly aiSearch: boolean;
  readonly title: string;
  readonly description: string;
};

const SWITCHES = ["searchEngines", "aiSearch"] as const;
const TEXTS = ["title", "description"] as const;

/** The form's choices, or null when a field is repeated, a switch sends anything but "on", or a text is not text. */
export function parseSearchForm(form: FormData): SearchForm | null {
  const value = (name: string): string | null | undefined => {
    const all = form.getAll(name);
    if (all.length === 0) return undefined;
    return all.length === 1 && typeof all[0] === "string" ? all[0] : null;
  };
  const switches = { searchEngines: false, aiSearch: false };
  for (const name of SWITCHES) {
    const sent = value(name);
    if (sent === null || (sent !== undefined && sent !== "on")) return null;
    switches[name] = sent === "on";
  }
  const texts = { title: "", description: "" };
  for (const name of TEXTS) {
    const sent = value(name);
    if (sent === null) return null;
    texts[name] = sent ?? "";
  }
  return { ...switches, ...texts };
}
