// Sensitive pictures: the self-labels a picture's use may carry (sh.unset.embed.defs#imageRef `labels`) and what the
// viewer chose for each (sh.unset.actor.preferences `sensitivePictures`, Settings › Privacy). Visitors get the default.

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

/** Every label blurred: what a visitor sees, and a member whose choices could not be read. */
export const SENSITIVE_DEFAULT: SensitivePictures = {
  nudity: "blur",
  sexual: "blur",
  porn: "blur",
  graphicMedia: "blur",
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

/** Labels in SELF_LABELS order, each once; none is undefined, so a use without labels stays as it was. */
export function orderedLabels(labels: Iterable<string>): SelfLabel[] | undefined {
  const given = new Set(labels);
  const kept = SELF_LABELS.filter((label) => given.has(label));
  return kept.length === 0 ? undefined : kept;
}
