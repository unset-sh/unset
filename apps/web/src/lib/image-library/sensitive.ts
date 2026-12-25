// Sensitive pictures: the self-labels a card may carry (sh.unset.card `labels`) and what the
// viewer chose for each (sh.unset.preferences `sensitivePictures`, Settings › Privacy). Visitors get the default.

/** The self-labels a use may carry, as other atproto apps name them (com.atproto.label.defs#selfLabel). */
export const SELF_LABELS = ["nudity", "sexual", "porn", "graphic-media"] as const;
export type SelfLabel = (typeof SELF_LABELS)[number];

export type PictureChoice = "show" | "blur" | "hide";
export type SensitivePictures = {
  readonly nudity: PictureChoice;
  readonly sexual: PictureChoice;
  readonly porn: PictureChoice;
  readonly graphicMedia: PictureChoice;
};

/** Each label's preference key and the name a person reads, in SELF_LABELS order. */
export const LABELS: readonly {
  readonly label: SelfLabel;
  readonly key: keyof SensitivePictures;
  readonly name: string;
}[] = [
  { label: "nudity", key: "nudity", name: "Nudity" },
  { label: "sexual", key: "sexual", name: "Sexual content" },
  { label: "porn", key: "porn", name: "Porn" },
  { label: "graphic-media", key: "graphicMedia", name: "Graphic violence or gore" },
];

/** Every label blurred: what a visitor sees. */
export const SENSITIVE_DEFAULT: SensitivePictures = {
  nudity: "blur",
  sexual: "blur",
  porn: "blur",
  graphicMedia: "blur",
};

/** Every label hidden: a member whose choices could not be read, who may have chosen so. */
export const SENSITIVE_UNREAD: SensitivePictures = {
  nudity: "hide",
  sexual: "hide",
  porn: "hide",
  graphicMedia: "hide",
};

/** How a picture with these labels is drawn: the strictest choice among them, and the names of the labels that chose it. */
export type Verdict = { readonly show: "show" } | { readonly show: "blur" | "hide"; readonly names: readonly string[] };

const STRICTNESS: Record<PictureChoice, number> = { show: 0, blur: 1, hide: 2 };

export function verdictOf(labels: readonly SelfLabel[] | undefined, choices: SensitivePictures): Verdict {
  const carried = LABELS.filter((each) => labels?.includes(each.label));
  const strictest = carried.reduce<PictureChoice>(
    (most, each) => (STRICTNESS[choices[each.key]] > STRICTNESS[most] ? choices[each.key] : most),
    "show",
  );
  if (strictest === "show") return { show: "show" };
  return { show: strictest, names: carried.filter((each) => choices[each.key] === strictest).map((each) => each.name) };
}

/** The verdict for the viewer a page's data is for. */
export const verdictFor = (labels: readonly SelfLabel[] | undefined, data: unknown): Verdict =>
  verdictOf(labels, (data as { sensitivePictures?: SensitivePictures }).sensitivePictures ?? SENSITIVE_DEFAULT);

/** Labels in SELF_LABELS order, each once; none is undefined, so a use without labels stays as it was. */
export function orderedLabels(labels: Iterable<string>): SelfLabel[] | undefined {
  const given = new Set(labels);
  const kept = SELF_LABELS.filter((label) => given.has(label));
  return kept.length === 0 ? undefined : kept;
}
