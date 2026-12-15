import { render } from "svelte/server";
import { expect, test } from "vitest";
import DeletionBanner from "./deletion-banner.svelte";

test("the banner says when the account can be deleted and links to cancel, with no way to dismiss it", () => {
  const { body } = render(DeletionBanner, {
    props: {
      request: {
        requestedAt: "2026-12-14T23:00:00.000Z",
        deletableFrom: "2026-12-17T23:00:00.000Z",
        expiresAt: "2026-12-24T23:00:00.000Z",
      },
    },
  });
  expect(body).toContain("Someone asked to delete your account");
  expect(body).toContain("2026");
  expect(body).toMatch(/<a[^>]*href="\/settings\/account"[^>]*>cancel it/);
  expect(body).not.toContain("<button");
});
