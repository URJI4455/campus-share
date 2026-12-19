import { imageUrl } from "./api";
import { escapeHtml as esc } from "./ui-utils";

export function relativeTime(value: unknown, now = Date.now()): string {
  const time = new Date(String(value ?? "")).getTime();
  if (!Number.isFinite(time)) return "";
  const minutes = Math.max(0, Math.floor((now - time) / 60000));
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "Yesterday";
  return `${days} days ago`;
}

export function verifiedBadge(verified: unknown): string {
  return verified === true
    ? '<span class="verified-badge" aria-label="Verified student" title="Verified student">✓</span>'
    : "";
}

export function listingPrice(type: string, value: unknown): string {
  const amount = Number(value).toLocaleString();
  if (type === "wanted_buy" || type === "wanted_borrow")
    return `Budget · ETB ${amount}`;
  return `ETB ${amount}${type === "for_borrow" ? " / day" : ""}`;
}

export function avatar(username: unknown, id: unknown): string {
  return `<span class="avatar"><span aria-hidden="true">${esc(
    String(username || "S")
      .charAt(0)
      .toUpperCase(),
  )}</span>${id ? `<img src="${esc(imageUrl(String(id)))}" alt="" />` : ""}</span>`;
}

export function gallery(ids: string[], title: string): string {
  const slides = ids.length
    ? ids
        .map(
          (id) =>
            `<div class="gallery-slide"><img src="${esc(imageUrl(id))}" alt="${esc(title)}" /><span class="gallery-placeholder" aria-hidden="true">▣</span></div>`,
        )
        .join("")
    : '<div class="gallery-slide"><span class="gallery-placeholder">No photo</span></div>';
  return `<div class="gallery"><div class="detail-gallery" tabindex="0" aria-label="Image gallery">${slides}</div>${ids.length > 1 ? '<div class="gallery-controls"><button class="button secondary" type="button" data-gallery-step="-1">Previous</button><span class="gallery-count" aria-live="polite"></span><button class="button secondary" type="button" data-gallery-step="1">Next</button></div>' : ""}</div>`;
}

export function feedCard(item: any, kind: "listing" | "report"): string {
  const listing = kind === "listing";
  const title = listing ? item.title : item.item_name;
  const label = String(
    listing ? item.listing_type : item.report_type,
  ).replaceAll("_", " ");
  const image = item.image_id
    ? `<img src="${esc(imageUrl(item.image_id))}" alt="${esc(title)}" loading="lazy" />`
    : "";
  return `<article class="listing-card">
    <button class="listing-image ${item.report_type === "found" ? "found-image" : ""}" data-detail-${kind}="${esc(item.id)}" aria-label="Open ${esc(title)}"><span aria-hidden="true">${listing ? "▣" : "⌕"}</span>${image}</button>
    <div class="listing-body">
      <div class="card-meta"><span class="tag ${item.report_type === "found" ? "tag-green" : ""}">${esc(label)}</span><span>${esc(item.campus)}</span></div>
      <button class="card-title" data-detail-${kind}="${esc(item.id)}">${esc(title)}</button>
      ${listing ? `<p class="price">${esc(listingPrice(item.listing_type, item.price_etb))}</p>` : `<p class="clamp">${esc(item.description)}</p><p><button class="link-button" data-profile="${esc(item.owner_username)}">@${esc(item.owner_username)}</button> ${verifiedBadge(item.owner_verified)}</p>`}
      <p class="muted">${esc(relativeTime(item.created_at))}</p>
    </div>
  </article>`;
}
