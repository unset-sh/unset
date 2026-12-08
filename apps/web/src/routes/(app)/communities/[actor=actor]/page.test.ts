import { render } from "svelte/server";
import { expect, test } from "vitest";
import Page from "./+page.svelte";

type Props = Parameters<typeof Page>[1];
const GROUP = { did: "did:plc:cccccccccccccccccccccccc", handle: "riders.c.unset.test" };
const page = (community: object) => render(Page, { props: { data: { community } } as unknown as Props }).body;

test("a public community shows its name and description", () => {
  const body = page({ ...GROUP, about: { displayName: "Riders", description: "We ride." } });
  expect(body).toContain("Riders");
  expect(body).toContain("We ride.");
});

test("a members-only community shows only its handle, and says why", () => {
  const body = page(GROUP);
  expect(body).toContain("riders.c.unset.test");
  expect(body).toContain("Only this community's members can see what it is about.");
});
