const API =
  import.meta.env.VITE_API_BASE ??
  (import.meta.env.DEV ? "http://localhost:3000/api/v1" : "/api/v1");
let csrfToken = "";
export type ApiError = Error & {
  status?: number;
  code?: string;
  fields?: string[];
  requestId?: string;
};
export async function api<T = any>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !(options.body instanceof FormData))
    headers.set("Content-Type", "application/json");
  if (
    ["POST", "PUT", "PATCH", "DELETE"].includes(
      (options.method ?? "GET").toUpperCase(),
    ) &&
    csrfToken
  )
    headers.set("X-CSRF-Token", csrfToken);
  const response = await fetch(`${API}${path}`, {
    ...options,
    headers,
    credentials: "include",
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(
      data?.error?.message ?? `Request failed (${response.status})`,
    ) as ApiError;
    err.status = response.status;
    err.code = data?.error?.code;
    err.fields = data?.error?.fields;
    err.requestId = data?.error?.requestId;
    if (response.status >= 500 && err.requestId)
      err.message += ` (reference: ${err.requestId})`;
    throw err;
  }
  return data as T;
}
export function setCsrf(value: string) {
  csrfToken = value;
}
export async function refreshCsrf() {
  try {
    const data = await api<{ csrfToken: string }>("/auth/csrf");
    csrfToken = data.csrfToken;
  } catch {
    csrfToken = "";
  }
}
export function imageUrl(id: string) {
  return `${API}/media/${encodeURIComponent(id)}`;
}
export async function fetchImage(id: string): Promise<Blob> {
  const response = await fetch(imageUrl(id), { credentials: "include" });
  if (!response.ok) throw new Error("Image could not be loaded.");
  return response.blob();
}
