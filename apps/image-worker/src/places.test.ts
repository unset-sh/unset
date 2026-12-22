import { expect, test } from "bun:test";
import { createPlaces } from "./places.ts";

const settled = async (promise: Promise<unknown>) => {
  let done = false;
  void promise.then(() => (done = true));
  await Bun.sleep(0);
  return done;
};

test("a_picture_needing_both_places_waits_for_the_other_and_is_then_alone", async () => {
  const take = createPlaces(2);
  const light = await take(1);
  const heavy = take(2);
  expect(await settled(heavy)).toBe(false);
  const later = take(1);
  // It does not pass the heavy one that asked first.
  expect(await settled(later)).toBe(false);
  light();
  const giveBack = await heavy;
  expect(await settled(later)).toBe(false);
  giveBack();
  expect(await settled(later)).toBe(true);
});

test("two_light_pictures_run_side_by_side", async () => {
  const take = createPlaces(2);
  await take(1);
  expect(await settled(take(1))).toBe(true);
});
