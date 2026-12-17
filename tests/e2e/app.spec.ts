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
    if (url.pathname.endsWith("/reference/universities"))
      return json({
        universities: [{ id: "uni-hu", name: "Haramaya University" }],
      });
    if (url.pathname.endsWith("/campuses"))
      return json({ campuses: [{ id: "campus-main", name: "Main" }] });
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
    page.getByText("Scientific calculator", { exact: true }),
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
  await expect(page.getByText(/Two steps:.*confirm your email/i)).toBeVisible();
});

test("unverified student is taken to the Phase 2 verification form after sign-in", async ({
  page,
}) => {
  let signedIn = false;
  await page.route("http://localhost:3000/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();
    const json = (body: unknown, status = 200) =>
      route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify(body),
      });

    if (path.endsWith("/auth/csrf"))
      return json({ error: { message: "Sign in to continue." } }, 401);
    if (path.endsWith("/me") && method === "GET")
      return signedIn
        ? json({
            actor: {
              id: "student-1",
              email: "student@example.test",
              username_display: "student1",
              verificationStatus: "unverified",
              current_session_id: "session-1",
              avatar_media_id: null,
              bio: "",
            },
          })
        : json({ error: { message: "Not signed in" } }, 401);
    if (path.endsWith("/auth/login")) {
      signedIn = true;
      return json({
        actor: {
          id: "student-1",
          email: "student@example.test",
          username: "student1",
          verificationStatus: "unverified",
        },
        csrfToken: "test-csrf",
      });
    }
    if (path.endsWith("/me/verification")) return json({ applications: [] });
    if (path.endsWith("/me/sessions"))
      return json({ sessions: [{ id: "session-1" }] });
    if (path.endsWith("/me/notification-preferences"))
      return json({
        preferences: { email_lf_matches: true, email_expirations: true },
      });
    if (path.endsWith("/me/restrictions"))
      return json({ restrictions: [], appealTargets: [] });
    if (path.endsWith("/reference/universities"))
      return json({
        universities: [{ id: "uni-hu", name: "Haramaya University" }],
      });
    if (path.endsWith("/campuses"))
      return json({ campuses: [{ id: "campus-main", name: "Main" }] });
    if (path.endsWith("/academic-units"))
      return json({
        academicUnits: [{ id: "unit-cs", name: "Computer Science" }],
      });
    return json({});
  });

  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.getByLabel("Email or username").fill("student@example.test");
  await page.getByLabel("Password").fill("ValidPass123");
  await page
    .locator("#login-form")
    .getByRole("button", { name: "Sign in", exact: true })
    .click();

  await expect(page).toHaveURL(/page=account/);
  await expect(
    page.getByRole("heading", { name: "Account & verification" }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Step 2: Verify that you are a Haramaya University student.",
    ),
  ).toBeVisible();
  await expect(page.getByLabel("ID card front")).toBeVisible();
  await expect(page.getByLabel("ID card back")).toBeVisible();

  await page.locator("#campus-select").selectOption("campus-main");
  await expect(page.getByLabel("Department / academic unit")).toBeEnabled();
  await expect(page.getByLabel("Department / academic unit")).toHaveValue("");
  await expect(
    page.getByRole("option", { name: "Computer Science" }),
  ).toBeAttached();
});

