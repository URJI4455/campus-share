import { describe, expect, it } from "vitest";
import { escapeHtml, statusLabel } from "./ui-utils";
describe("UI formatting helpers", () => {
  it("escapes markup in user supplied content", () =>
    expect(escapeHtml('<img src=x onerror="1">')).toBe(
      "&lt;img src=x onerror=&quot;1&quot;&gt;",
    ));
  it("formats status tokens for display", () =>
    expect(statusLabel("pending_review")).toBe("pending review"));
});
