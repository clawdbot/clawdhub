import { useRouter } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Container } from "../components/layout/Container";
import { TemplateDetailPage } from "../components/TemplateDetailPage";
import { buildSocialMetaHead } from "../lib/og";
import {
  fetchPackageFile,
  fetchPackageVersion,
  type PackageVersionDetail,
  type PackageDetailResponse,
} from "../lib/packageApi";
import { getClawHubSiteUrl } from "../lib/site";
import { getTemplateManifestPath } from "../lib/templateDetail";
import {
  requireCurrentTemplateInventory,
  type TemplateDisplayInventory,
} from "../lib/templateDisplayInventory";
import { fetchPublicTemplateFile } from "../lib/templateFileReader";
import { loadTemplatePackage } from "../lib/templatePackage";
import { buildTemplateDetailHref } from "../lib/templateRoutes";
import { getTemplateShareCopy } from "../lib/templateShare";

type TemplateDetailData = {
  detail: PackageDetailResponse;
  inventory?: TemplateDisplayInventory;
  contents: string | null;
  llmAnalysis: NonNullable<PackageVersionDetail["version"]>["llmAnalysis"] | null;
};

export async function loadPublisherTemplate(
  params: { owner: string; slug: string },
  officialVersion?: string,
): Promise<TemplateDetailData> {
  const response = await loadTemplatePackage(params, "template-inventory", officialVersion);
  const { templateInventory, templateRelease, ...detail } = response;
  if ("templateInventory" in response) {
    const inventory = requireCurrentTemplateInventory(templateInventory, detail, params);
    return { detail, inventory, contents: null, llmAnalysis: null };
  }
  // Treat an authoritative null preview as unavailable, not a trigger to read other files.
  if (
    templateRelease &&
    templateRelease.version === detail.package.latestVersion &&
    detail.package.channel !== "private" &&
    detail.package.scanStatus !== "malicious"
  ) {
    return {
      detail,
      contents: templateRelease.contents,
      llmAnalysis: templateRelease.llmAnalysis ?? null,
    };
  }
  // Private/held releases retain their original viewer-authorized file and audit reads,
  // as do older registries which return only ordinary package metadata.
  let contents: string | null = null;
  let llmAnalysis: TemplateDetailData["llmAnalysis"] = null;
  const { name, latestVersion } = detail.package;
  if (latestVersion) {
    const readFile = officialVersion === undefined ? fetchPackageFile : fetchPublicTemplateFile;
    const [rootContents, packageJson, release] = await Promise.all([
      readFile(name, "CLAW.md", latestVersion),
      readFile(name, "package.json", latestVersion),
      officialVersion === undefined
        ? fetchPackageVersion(name, latestVersion)
        : fetchPackageVersion(name, latestVersion, { viewerMode: "anonymous" }),
    ]);
    if (release?.version?.version === latestVersion) {
      llmAnalysis = release.version.llmAnalysis ?? null;
    }
    const manifestPath = getTemplateManifestPath(packageJson);
    contents =
      manifestPath === "CLAW.md" ? rootContents : await readFile(name, manifestPath, latestVersion);
  }
  return { detail, contents, llmAnalysis };
}

export function templateDetailHead({ loaderData }: { loaderData?: TemplateDetailData }) {
  const pkg = loaderData?.detail.package;
  const owner = loaderData?.detail.owner?.handle;
  if (!pkg || !owner || pkg.channel === "private") return {};
  const path = buildTemplateDetailHref(pkg.name, owner);
  if (!path) return {};
  const site = getClawHubSiteUrl();
  const copy = getTemplateShareCopy(pkg);
  const title = copy.title + " — ClawHub Templates";
  const params = new URLSearchParams({ v: "2", name: pkg.name, owner });
  if (pkg.latestVersion) params.set("version", pkg.latestVersion);
  const head = buildSocialMetaHead({
    title,
    description: copy.description,
    url: site + path,
    image: site + "/og/template.png?" + params,
  });
  return {
    ...head,
    meta: [
      ...head.meta,
      { property: "og:type", content: "website" },
      { name: "twitter:image:alt", content: title },
    ],
  };
}

export function TemplateDetailError() {
  const router = useRouter();
  return (
    <main className="template-detail-page">
      <Container size="narrow">
        <div role="alert" className="space-y-3 py-12 text-center">
          <h1 className="text-xl font-semibold">Could not load this Template</h1>
          <p className="text-ink-soft">
            The registry could not return the Template details. Please try again.
          </p>
          <button
            type="button"
            className="underline underline-offset-4"
            onClick={() => void router.invalidate()}
          >
            Try again
          </button>
        </div>
      </Container>
    </main>
  );
}

export function TemplateDetailRouteView({
  data,
  owner,
  pendingNotice,
}: {
  data: TemplateDetailData;
  owner: string;
  pendingNotice?: ReactNode;
}) {
  const { detail, contents, llmAnalysis, inventory } = data;
  return (
    <TemplateDetailPage
      key={[detail.package!.name, detail.package!.latestVersion, inventory?.artifact.sha256].join(
        ":",
      )}
      detail={detail}
      contents={contents}
      inventory={inventory}
      llmAnalysis={llmAnalysis}
      fallbackOwner={owner}
      pendingNotice={pendingNotice}
    />
  );
}
