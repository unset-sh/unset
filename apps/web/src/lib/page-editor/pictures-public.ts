/** What the member is told while a picture no public card shows can still be opened by anyone in their account. */
export const PICTURES_PUBLIC =
  "Some of your pictures can still be opened outside unset, though unset finds no public card that shows them. unset makes them private as soon as it can.";

/** What the member is told of those that unset cannot make private: another app stored them, and no later try changes that. */
export const PICTURES_STAY =
  "Some pictures that another app added to your account stay public. They are larger than unset can move, or in a form it can't read, so anyone can still open them outside unset, though unset finds no public card that shows them. To take one away, delete it in Your pictures if it is listed there, or with that app.";

/** Both, as an answer about the member's cards has them; empty when every picture without a public card is private. */
export const picturesLeft = (answer: { readonly picturesPublic?: boolean; readonly picturesStay?: boolean }): string =>
  [answer.picturesPublic === true ? PICTURES_PUBLIC : "", answer.picturesStay === true ? PICTURES_STAY : ""]
    .filter((said) => said !== "")
    .join(" ");
