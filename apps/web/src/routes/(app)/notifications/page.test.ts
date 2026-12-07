// The request detail as the server renders it (svelte/server render(), Svelte 5). The answer's outcome goes into a
// status line that is on the page before the answer, so a screen reader reads the change out; a region inserted
// already filled often is not.
import { render } from "svelte/server";
import { expect, test } from "vitest";
import Page from "./+page.svelte";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const data = {
  inbox: { entries: [], more: false },
  requests: [
    {
      did: DID,
      kind: "friend",
      handle: "ada.example.com",
      createdAt: "2026-12-01T00:00:00.000Z",
    },
  ],
  chosen: null,
  request: `friend:${DID}`,
  filter: null,
  selecting: false,
};
type Props = Parameters<typeof Page>[1];
const statusOf = (body: string) =>
  /<div role="status"[^>]*>([\s\S]*?)<\/div>/.exec(body.replaceAll(/<!--[\s\S]*?-->/g, ""))?.[1];

test("the status line is on the page, empty, before the request is answered", () => {
  const { body } = render(Page, {
    props: { data, form: null } as unknown as Props,
  });
  expect(statusOf(body)?.trim()).toBe("");
  expect(body).toContain("Accept request");
});

test("answering fills that status line and removes the controls", () => {
  const form = { answered: { did: DID, kind: "friend", approved: true } };
  const { body } = render(Page, { props: { data, form } as unknown as Props });
  expect(statusOf(body)).toContain("Request accepted");
  expect(body).not.toContain("Accept request");
});

test("a failed answer is shown once, beside the request", () => {
  const form = {
    error: "The service is unavailable.",
    did: DID,
    kind: "friend",
  };
  const { body } = render(Page, { props: { data, form } as unknown as Props });
  expect(body.match(/role="alert"/g)).toHaveLength(1);
  expect(body).toContain("Couldn’t answer the request.");
});
