import { describe, expect, it } from "vitest";
import {
  canRestoreEnforcementHidden,
  isValidCalendarDate,
  isContactRevealAllowed,
  matchScore,
  validateListing,
  validateLostFound,
} from "./policy.js";
const description =
  "A well maintained item with clear details about its condition, accessories, pickup arrangements, and useful information for a student before contacting its owner. "
    .repeat(2)
    .slice(0, 350);
describe("Campus Share policy", () => {
  it("rejects impossible calendar dates before database insertion", () => {
    expect(isValidCalendarDate("2024-02-29")).toBe(true);
    expect(isValidCalendarDate("2026-02-31")).toBe(false);
    expect(isValidCalendarDate("2026-13-01")).toBe(false);
    expect(isValidCalendarDate("2026-2-01")).toBe(false);
  });
  it("validates required sale photos, price, and contact", () => {
    expect(
      validateListing({
        listingType: "for_sale",
        price: 0,
        images: 0,
        description,
      }),
    ).toContain("Price or budget must be greater than zero ETB.");
    expect(
      validateListing({
        listingType: "for_sale",
        price: 50,
        images: 1,
        description,
        phone: "+251911234567",
      }),
    ).toEqual([]);
  });
  it("accepts short useful descriptions and rejects fewer than 30 non-padding characters", () => {
    expect(
      validateListing({
        listingType: "wanted_buy",
        price: 25,
        images: 0,
        description: "Looking for a used biology textbook.",
        telegram: "@campus_user",
      }),
    ).toEqual([]);
    expect(
      validateLostFound({
        reportType: "lost",
        description: "Too short",
        imageCount: 0,
        location: "Library",
        phone: "+251911234567",
      }),
    ).toContain("Description must be 30 to 500 characters.");
    expect(
      validateListing({
        listingType: "wanted_buy",
        price: 25,
        images: 0,
        description: `${" ".repeat(30)}x`,
        telegram: "@campus_user",
      }),
    ).toContain("Description must be 30 to 500 characters.");
  });
  it("allows wanted posts without photos and requires borrow duration", () => {
    expect(
      validateListing({
        listingType: "wanted_borrow",
        price: 25,
        images: 0,
        description,
        telegram: "@campus_user",
      }),
    ).toContain("Borrowing duration must be 1 to 30 days.");
    expect(
      validateListing({
        listingType: "wanted_buy",
        price: 25,
        images: 0,
        description,
        telegram: "@campus_user",
      }),
    ).toEqual([]);
  });
  it("requires a photo for found reports and a contact method", () => {
    expect(
      validateLostFound({
        reportType: "found",
        description,
        imageCount: 0,
        location: "Library",
      }),
    ).toContain("Found reports require exactly one photo.");
    expect(
      validateLostFound({
        reportType: "lost",
        description,
        imageCount: 0,
        location: "Library",
        phone: "+251911234567",
      }),
    ).toEqual([]);
  });
  it("restricts contact reveal to active verified accounts without restrictions", () => {
    expect(isContactRevealAllowed("active", true, false)).toBe(true);
    expect(isContactRevealAllowed("active", false, false)).toBe(false);
    expect(isContactRevealAllowed("hidden", true, false)).toBe(false);
  });
  it("scores same-category lost and found matches", () => {
    const lost = {
      categoryId: "1",
      name: "blue backpack",
      description: "notebook campus library",
      campusId: "a",
      date: "2026-12-01",
    };
    const found = {
      categoryId: "1",
      name: "blue backpack",
      description: "notebook near library",
      campusId: "a",
      date: "2026-12-02",
    };
    expect(matchScore(lost, found)).toBeGreaterThan(10);
    expect(matchScore(lost, { ...found, categoryId: "2" })).toBe(0);
  });
  it("restores enforcement-hidden content only if still eligible", () => {
    expect(canRestoreEnforcementHidden(true, true, false)).toBe(true);
    expect(canRestoreEnforcementHidden(true, true, true)).toBe(false);
  });
});
