import { describe, expect, it } from "vitest";
import {
  avatar,
  feedCard,
  gallery,
  listingPrice,
  relativeTime,
  verifiedBadge,
} from "./feed-ui";

describe("feed presentation", () => {
  it("formats timestamps relative to the creation time", () => {
    const now = Date.parse("2026-12-19T12:00:00Z");
    expect(relativeTime("2026-12-19T11:55:00Z", now)).toBe("5 min ago");
    expect(relativeTime("2026-12-19T10:00:00Z", now)).toBe("2 hours ago");
    expect(relativeTime("2026-12-18T12:00:00Z", now)).toBe("Yesterday");
    expect(relativeTime("invalid", now)).toBe("");
  });
  it("only shows a badge for a verified profile", () => {
    expect(verifiedBadge(true)).toContain("Verified student");
    expect(verifiedBadge(false)).toBe("");
    expect(verifiedBadge(undefined)).toBe("");
  });
  it("labels budgets and daily rates for their listing types", () => {
    expect(listingPrice("wanted_buy", 100)).toContain("Budget");
    expect(listingPrice("for_borrow", 100)).toContain("/ day");
    expect(listingPrice("for_sale", 100)).not.toContain("/ day");
  });
  it("renders safe titles and image fallbacks", () => {
    expect(
      feedCard(
        { id: "1", title: "<item>", listing_type: "for_sale", price_etb: 10 },
        "listing",
      ),
    ).toContain("&lt;item&gt;");
    expect(avatar("student", null)).toContain("S");
    expect(gallery(["one", "two"], "Item")).toContain("data-gallery-step");
    expect(gallery([], "Item")).toContain("No photo");
  });
});
