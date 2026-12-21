import { defineEventHandler, getQuery, getRequestHost, setHeader } from "h3";
import { fetchImageDataUrl, fetchPublisherProfileImageDataUrl } from "../../og/fetchImageDataUrl";
import { fetchPluginOgMeta } from "../../og/fetchPluginOgMeta";
import { resolveOgDownloadsDisplay } from "../../og/formatOgStats";
import {
  ensureResvgWasm,
  getFontBuffers,
  getMarkDataUrl,
  getWatermarkDataUrl,
} from "../../og/ogAssets";
import { cleanString, getApiBase } from "../../og/ogRequest";
import { buildPluginOgSvg } from "../../og/pluginOgSvg";
import { pngResponse } from "../../og/pngResponse";
import { buildOgDownloadsStat } from "../../og/registryOgSvg";

type OgQuery = {
  name?: string;
  owner?: string;
  title?: string;
  description?: string;
  downloads?: string;
  installs?: string;
  avatar?: string;
  v?: string;
};

function auditLabel(status: string | null | undefined) {
  switch (status) {
    case "clean":
    case "suspicious":
    case "malicious":
    case "pending":
      return status.toUpperCase();
    case "not-run":
      return "NOT RUN";
    default:
      return null;
  }
}

export default defineEventHandler(async (event) => {
  const query = getQuery(event) as OgQuery;
  const name = cleanString(query.name);
  if (!name) {
    setHeader(event, "Content-Type", "text/plain; charset=utf-8");
    return "Missing `name` query param.";
  }

  const ownerFromQuery = cleanString(query.owner);
  const titleFromQuery = cleanString(query.title);
  const descriptionFromQuery = cleanString(query.description);
  const avatarFromQuery = cleanString(query.avatar);
  const needFetch = !ownerFromQuery || !titleFromQuery || !descriptionFromQuery;
  const meta = needFetch ? await fetchPluginOgMeta(name, getApiBase(getRequestHost(event))) : null;
  const packageName = meta?.name || name;
  const owner = ownerFromQuery || meta?.owner || "";
  const ownerLabel = owner ? `@${owner}` : "ClawHub";
  const title = titleFromQuery || meta?.displayName || packageName;
  const description =
    descriptionFromQuery || meta?.summary || "OpenClaw plugin published on ClawHub.";

  const [markDataUrl, watermarkDataUrl, fontBuffers] = await Promise.all([
    getMarkDataUrl(),
    getWatermarkDataUrl(),
    ensureResvgWasm().then(() => getFontBuffers()),
  ]);
  // The card shows the plugin's own icon; the publisher avatar is only a fallback.
  const pluginIconDataUrl = avatarFromQuery
    ? null
    : await fetchPublisherProfileImageDataUrl(meta?.icon);
  const avatarDataUrl =
    pluginIconDataUrl ?? (await fetchImageDataUrl(avatarFromQuery || meta?.ownerImage));

  // Never attach a registry result to caller-supplied plugin identity or copy.
  const customCard = ownerFromQuery || titleFromQuery || descriptionFromQuery || avatarFromQuery;
  const audit = customCard ? null : auditLabel(meta?.scanStatus);
  const stats = [buildOgDownloadsStat(resolveOgDownloadsDisplay(query, meta?.stats.downloads))];
  if (audit) stats.push({ label: "Audit", value: audit });

  const svg = buildPluginOgSvg({
    markDataUrl,
    watermarkDataUrl,
    avatarDataUrl,
    title,
    description,
    packageName,
    ownerLabel,
    installCommand: {
      subject: "plugins",
      action: "install",
      target: `clawhub:${packageName}`,
    },
    stats,
  });

  // Scans and icons can change without a release. Retry incomplete renders on the next fetch.
  const cacheControl =
    audit && (!meta?.icon || pluginIconDataUrl) ? "public, max-age=300" : "no-store";
  return pngResponse(svg, fontBuffers, cacheControl, { mode: "width", value: 1200 });
});
