import { expect, test } from "@playwright/test";

test("student can sign in and reach Marketplace", async ({ page }) => {
  await page.route("http://localhost:3000/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const json = (body: unknown, status = 200) =>
      route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    if (url.pathname.endsWith("/auth/csrf"))
      return json({ csrfToken: "test-csrf" });
    if (url.pathname.endsWith("/me") && method === "GET")
      return json({ error: { message: "Not signed in" } }, 401);
    if (url.pathname.endsWith("/auth/login"))
      return json({
        actor: {
          id: "student-1",
          email: "student@example.test",
          username_display: "student1",
          verificationStatus: "verified",
        },
        csrfToken: "test-csrf",
      });
    if (url.pathname.endsWith("/marketplace/listings"))
      return json({
        listings: [
          {
            id: "item-1",
            listing_type: "for_sale",
            campus: "Main Campus",
            title: "Scientific calculator",
            price_etb: "800",
            description: "A clean calculator for coursework.",
            owner_username: "student2",
            category: "Study supplies",
          },
        ],
      });
    if (url.pathname.endsWith("/categories"))
      return json({ categories: [{ id: "study", name: "Study supplies" }] });
    return json({});
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.getByLabel("Email or username").fill("student@example.test");
  await page.getByLabel("Password").fill("ValidPass123");
  await page
    .locator("#login-form")
    .getByRole("button", { name: "Sign in", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "What are you looking for today?" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: /Marketplace/ })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: "Scientific calculator" }),
  ).toBeVisible();
});

test("registration form separates email and student verification steps", async ({
  page,
}) => {
  await page.route("http://localhost:3000/api/v1/**", async (route) => {
    if (new URL(route.request().url()).pathname.endsWith("/auth/csrf"))
      return route.fulfill({
        contentType: "application/json",
        body: '{"csrfToken":"test"}',
      });
    return route.fulfill({
      status: 401,
      contentType: "application/json",
      body: '{"error":{"message":"Not signed in"}}',
    });
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByLabel("Email")).toBeVisible();
  await expect(
    page.getByText("Student verification is a separate step."),
  ).toBeVisible();
});
