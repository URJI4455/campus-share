export type ListingType =
  "for_sale" | "wanted_buy" | "for_borrow" | "wanted_borrow";
export type ReportType = "lost" | "found";
export const MIN_DESCRIPTION_LENGTH = 30;

export const batches = [
  "1st Year",
  "2nd Year",
  "3rd Year",
  "4th Year",
  "5th Year",
  "6th Year",
  "GC",
] as const;
export const violationCodes = [
  "illegal_item",
  "weapon",
  "stolen_property",
  "fake_document",
  "cheating_service",
  "scam",
  "spam",
  "harassment",
  "contact_misuse",
  "other",
] as const;

export function isValidCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

export function validateContact(
  phone?: string | null,
  telegram?: string | null,
) {
  const errors: string[] = [];
  if (phone && !/^\+251[0-9]{9}$/.test(phone))
    errors.push("Phone must use the Ethiopian +251 format.");
  if (telegram && !/^@[A-Za-z0-9_]{5,32}$/.test(telegram))
    errors.push(
      "Telegram handle must start with @ and contain 5 to 32 letters, numbers, or underscores.",
    );
  if (!phone && !telegram) errors.push("Provide at least one contact method.");
  return errors;
}

export function validateListing(input: {
  listingType: ListingType;
  price: number;
  borrowDays?: number | null;
  images: number;
  description: string;
  phone?: string | null;
  telegram?: string | null;
}) {
  const errors: string[] = [];
  if (!Number.isFinite(input.price) || input.price <= 0)
    errors.push("Price or budget must be greater than zero ETB.");
  if (
    input.description.trim().length < MIN_DESCRIPTION_LENGTH ||
    input.description.length > 500
  )
    errors.push(
      `Description must be ${MIN_DESCRIPTION_LENGTH} to 500 characters.`,
    );
  errors.push(...validateContact(input.phone, input.telegram));
  const borrow =
    input.listingType === "for_borrow" || input.listingType === "wanted_borrow";
  if (
    borrow &&
    (!input.borrowDays || input.borrowDays < 1 || input.borrowDays > 30)
  )
    errors.push("Borrowing duration must be 1 to 30 days.");
  if (!borrow && input.borrowDays != null)
    errors.push("Borrowing duration applies only to borrowing listings.");
  const photoRequired =
    input.listingType === "for_sale" || input.listingType === "for_borrow";
  if (input.images < (photoRequired ? 1 : 0) || input.images > 4)
    errors.push(
      photoRequired ? "Add 1 to 4 images." : "Add no more than 4 images.",
    );
  return errors;
}

export function validateLostFound(input: {
  reportType: ReportType;
  description: string;
  imageCount: number;
  location: string;
  phone?: string | null;
  telegram?: string | null;
}) {
  const errors: string[] = [];
  if (
    input.description.trim().length < MIN_DESCRIPTION_LENGTH ||
    input.description.length > 500
  )
    errors.push(
      `Description must be ${MIN_DESCRIPTION_LENGTH} to 500 characters.`,
    );
  if (!input.location.trim()) errors.push("Campus location is required.");
  errors.push(...validateContact(input.phone, input.telegram));
  if (input.reportType === "found" && input.imageCount !== 1)
    errors.push("Found reports require exactly one photo.");
  if (input.reportType === "lost" && input.imageCount > 1)
    errors.push("Lost reports allow at most one photo.");
  return errors;
}

export function listingExpiration(from = new Date()) {
  return new Date(from.getTime() + 30 * 24 * 60 * 60 * 1000);
}
export function isContactRevealAllowed(
  status: string,
  verified: boolean,
  restricted: boolean,
) {
  return status === "active" && verified && !restricted;
}
export function matchScore(
  lost: {
    categoryId: string;
    name: string;
    description: string;
    campusId: string;
    date: string;
  },
  found: {
    categoryId: string;
    name: string;
    description: string;
    campusId: string;
    date: string;
  },
) {
  if (lost.categoryId !== found.categoryId) return 0;
  const words = (s: string) =>
    new Set(
      s
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[^\p{L}\p{N}\s]/gu, " ")
        .split(/\s+/)
        .filter((w) => w.length > 2),
    );
  const a = words(`${lost.name} ${lost.description}`);
  const b = words(`${found.name} ${found.description}`);
  const overlap = [...a].filter((w) => b.has(w)).length;
  if (!overlap) return 0;
  let score = overlap * 10;
  if (lost.campusId === found.campusId) score += 5;
  const days =
    Math.abs(new Date(lost.date).getTime() - new Date(found.date).getTime()) /
    86400000;
  score += Math.max(0, 7 - Math.floor(days));
  return score;
}

export function canRestoreEnforcementHidden(
  isActiveBeforeRestriction: boolean,
  stillWithinTtl: boolean,
  otherRestriction: boolean,
) {
  return isActiveBeforeRestriction && stillWithinTtl && !otherRestriction;
}
