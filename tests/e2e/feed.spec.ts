import { expect, test } from "@playwright/test";

test("marketplace search keeps focus, combines filters, and clears", async ({
  page,
}) => {
  await page.route("http://localhost:3000/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const json = (body: unknown) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    if (path.endsWith("/auth/csrf")) return json({ csrfToken: "test" });
    if (path.endsWith("/me"))
      return json({
        actor: {
          id: "1",
          username_display: "student",
          verificationStatus: "verified",
        },
      });
    if (path.endsWith("/categories")) return json({ categories: [] });
    if (path.endsWith("/reference/universities"))
      return json({ universities: [] });
    if (path.endsWith("/marketplace/listings")) {
      const title = url.searchParams.get("q") ? "Calculator" : "All items";
      return json({
        listings: [
          {
            id: "1",
            title,
            listing_type: "for_sale",
            price_etb: 10,
            campus: "Main",
          },
        ],
      });
    }
    return json({});
  });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: "Marketplace" })
    .click();
  const search = page.getByLabel("Search Marketplace");
  await search.fill("cal");
  await expect(page.getByText("Calculator", { exact: true })).toBeVisible();
  await expect(search).toBeFocused();
  await page.getByLabel("Listing type").selectOption("for_sale");
  await expect(search).toHaveValue("cal");
  await page.getByRole("button", { name: "Clear marketplace search" }).click();
  await expect(page.getByText("All items", { exact: true })).toBeVisible();
});

test("publishing guards repeated submissions and preserves a failed form", async ({
  page,
}) => {
  let submissions = 0;
  let release: () => void = () => {};
  const firstResponse = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("http://localhost:3000/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    if (path.endsWith("/auth/csrf")) return json({ csrfToken: "test" });
    if (path.endsWith("/me"))
      return json({
        actor: {
          id: "1",
          username_display: "student",
          verificationStatus: "verified",
        },
      });
    if (path.endsWith("/categories"))
      return json({ categories: [{ id: "study", name: "Study" }] });
    if (path.endsWith("/reference/universities"))
      return json({ universities: [] });
    if (
      path.endsWith("/marketplace/listings") &&
      route.request().method() === "POST"
    ) {
      submissions++;
      if (submissions === 1) {
        await firstResponse;
        return json({ error: { message: "Please retry" } }, 500);
      }
      return json({ id: "new" });
    }
    if (path.endsWith("/marketplace/listings")) return json({ listings: [] });
    return json({});
  });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: "Marketplace" })
    .click();
  await page.getByRole("button", { name: "Create listing" }).click();
  await page.getByLabel("Listing type").selectOption("wanted_buy");
  await page.getByLabel("Item name").fill("Calculator");
  await page
    .getByLabel(/Description/)
    .fill("Looking for a calculator for my coursework.");
  await page.getByLabel("Price / maximum budget (ETB)").fill("100");
  await page.getByRole("button", { name: "Publish listing" }).click();
  await expect(
    page.getByRole("button", { name: "Publishing…" }),
  ).toBeDisabled();
  await page.locator("#listing-form").dispatchEvent("submit");
  await expect.poll(() => submissions).toBe(1);
  release();
  await expect(page.getByRole("alert")).toHaveText("Please retry");
  await expect(page.getByLabel("Item name")).toHaveValue("Calculator");
  await page.getByRole("button", { name: "Publish listing" }).click();
  await expect(
    page.getByRole("button", { name: "Create listing" }),
  ).toBeVisible();
  expect(submissions).toBe(2);
});

test("report search and filters update the feed without losing focus", async ({
  page,
}) => {
  await page.route("http://localhost:3000/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const json = (body: unknown) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    if (path.endsWith("/auth/csrf")) return json({ csrfToken: "test" });
    if (path.endsWith("/me"))
      return json({
        actor: {
          id: "1",
          username_display: "student",
          verificationStatus: "verified",
        },
      });
    if (path.endsWith("/categories")) return json({ categories: [] });
    if (path.endsWith("/reference/universities"))
      return json({ universities: [] });
    if (path.endsWith("/lost-found/matches")) return json({ matches: [] });
    if (path.endsWith("/lost-found/reports")) {
      const found = url.searchParams.get("type") === "found";
      return json({
        reports: [
          {
            id: "r1",
            item_name: found ? "Found keys" : "Keys",
            report_type: found ? "found" : "lost",
            owner_username: "poster",
            owner_verified: true,
          },
        ],
      });
    }
    return json({});
  });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: "Lost & Found" })
    .click();
  const search = page.getByLabel("Search reports");
  await search.fill("keys");
  await expect(page.getByText("Keys", { exact: true })).toBeVisible();
  await expect(search).toBeFocused();
  await page.getByRole("button", { name: "Found", exact: true }).click();
  await expect(page.getByText("Found keys", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Verified student")).toBeVisible();
  await page.getByRole("button", { name: "Clear report search" }).click();
  await expect(search).toHaveValue("");
});

test("listing details support gallery navigation and poster profiles", async ({
  page,
}) => {
  const listing = {
    id: "l1",
    title: "Calculator",
    listing_type: "for_sale",
    price_etb: 100,
    campus: "Main",
    category: "Study",
    owner_username: "poster",
    owner_verified: true,
    media: [{ id: "a" }, { id: "b" }],
  };
  await page.route("http://localhost:3000/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    if (path.endsWith("/auth/csrf")) return json({ csrfToken: "test" });
    if (path.endsWith("/me"))
      return json({
        actor: {
          id: "1",
          username_display: "student",
          verificationStatus: "verified",
        },
      });
    if (path.endsWith("/categories")) return json({ categories: [] });
    if (path.endsWith("/reference/universities"))
      return json({ universities: [] });
    if (path.endsWith("/marketplace/listings/l1")) return json({ listing });
    if (path.endsWith("/marketplace/listings"))
      return json({ listings: [listing] });
    if (path.endsWith("/profiles/poster"))
      return json({
        profile: {
          username_display: "poster",
          verification_status: "verified",
        },
      });
    return json({});
  });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: "Marketplace" })
    .click();
  await page.getByRole("button", { name: "Calculator", exact: true }).click();
  await expect(page.getByText("1 / 2")).toBeVisible();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("2 / 2")).toBeVisible();
  await page.getByRole("button", { name: /Posted by.*poster/ }).click();
  await expect(page.getByRole("heading", { name: "@poster" })).toBeVisible();
});
