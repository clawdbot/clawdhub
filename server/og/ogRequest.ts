export function cleanString(value: unknown) {
  if (typeof value !== "string") return "";
  return value.trim();
}

/** Registry icons are absolute HTTPS URLs or paths served by the registry API. */
export function resolveRegistryIconUrl(value: unknown, apiBase: string) {
  if (typeof value !== "string") return null;
  const icon = value.trim();
  if (!icon.startsWith("https://") && !icon.startsWith("/api/v1/skill-icons/")) return null;
  try {
    return new URL(icon, `${apiBase.replace(/\/+$/, "")}/`).toString();
  } catch {
    return null;
  }
}

export function getApiBase(eventHost: string | null) {
  const direct = process.env.VITE_CONVEX_SITE_URL?.trim();
  if (direct) return direct;

  const site = process.env.SITE_URL?.trim() || process.env.VITE_SITE_URL?.trim();
  if (site) return site;

  if (eventHost) return `https://${eventHost}`;
  return "https://clawhub.ai";
}
