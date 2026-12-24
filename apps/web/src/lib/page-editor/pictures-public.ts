/** What the member is told while a picture no public card shows can still be opened by anyone in their account. */
export const PICTURES_PUBLIC =
  "Some of your pictures can still be opened outside unset, though unset finds no public card that shows them. unset makes them private as soon as it can.";

/** Where the member can delete the pictures that stay: in Your pictures, only with the app that added them, or some each. */
export type PicturesStay = "listed" | "unlisted" | "both";

const TO_DELETE = {
  listed: "you can delete them in Your pictures.",
  unlisted: "you can delete them with the app that added them.",
  both: "you can delete some of them in Your pictures, and the others with the app that added them.",
} as const satisfies Record<PicturesStay, string>;

/**
 * What the member is told of those that unset cannot make private: another app stored them, and no later try changes
 * that. `retried`: the last try could not read one of them, so only what is known then is said, and waiting comes before
 * deleting.
 */
export const picturesStayText = (where: PicturesStay, retried: boolean): string =>
  `${
    retried
      ? "Some of your pictures are still public, though unset finds no public card that shows them. The last time unset could read them, it couldn't move them. We'll keep trying. If you don't want to wait, "
      : "Some pictures that another app added to your account stay public. They are larger than unset can move, or in a form it can't read, so anyone can still open them outside unset, though unset finds no public card that shows them. If you don't want that, "
  }${TO_DELETE[where]}`;

/** What an answer about the member's cards says of pictures left public. */
export type PicturesLeft = {
  readonly picturesPublic?: boolean;
  readonly picturesStay?: PicturesStay | undefined;
  readonly picturesRetried?: boolean | undefined;
};

/** Both, in words; empty when every picture without a public card is private. */
export const picturesLeft = (answer: PicturesLeft): string =>
  [
    answer.picturesPublic === true ? PICTURES_PUBLIC : "",
    answer.picturesStay === undefined ? "" : picturesStayText(answer.picturesStay, answer.picturesRetried === true),
  ]
    .filter((said) => said !== "")
    .join(" ");
