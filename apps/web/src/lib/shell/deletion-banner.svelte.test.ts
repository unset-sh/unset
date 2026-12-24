import { render, screen } from "@testing-library/svelte";
import { expect, test } from "vitest";
import DeletionBanner from "./deletion-banner.svelte";

test("the banner says when the account can be deleted and links to cancel, with no way to dismiss it", () => {
  render(DeletionBanner, {
    props: {
      request: {
        id: "r1",
        requestedAt: "2026-12-14T23:00:00.000Z",
        deletableFrom: "2026-12-17T23:00:00.000Z",
        expiresAt: "2026-12-24T23:00:00.000Z",
      },
      begun: null,
    },
  });
  const banner = screen.getByRole("region");
  expect(banner).toHaveTextContent("Someone asked to delete your account");
  expect(banner).toHaveTextContent("2026");
  expect(screen.getByRole("link", { name: /cancel it/ })).toHaveAttribute("href", "/settings/account");
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

test("once the deletion has begun, the banner says it cannot be cancelled and links to finish it", () => {
  render(DeletionBanner, {
    props: {
      request: null,
      begun: { at: "2026-12-14T23:00:00.000Z", signInUntil: null },
    },
  });
  expect(screen.getByRole("region")).toHaveTextContent(
    "can't be cancelled. Your unset account is still active, and only you can finish it.",
  );
  expect(screen.getByRole("link", { name: /Finish it/ })).toHaveAttribute("href", "/settings/account");
  expect(screen.queryByRole("link", { name: /cancel it/ })).not.toBeInTheDocument();
});
