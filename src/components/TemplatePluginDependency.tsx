import { ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { fetchPackageVersion } from "../lib/packageApi";
import { parseScopedPackageName } from "../lib/pluginRoutes";
import { usePluginRouteLinks } from "../lib/usePluginRouteLinks";
import { MarketplaceIcon } from "./MarketplaceIcon";
import { OfficialBadge } from "./OfficialBadge";
import { TemplateCapabilityDialog } from "./TemplateCapabilityDialog";
import { TemplateDependencyIdentity } from "./TemplateDependencyIdentity";
import { Button } from "./ui/button";
import { Dialog, DialogDescription, DialogTrigger } from "./ui/dialog";

function PluginPreviewBody({
  name,
  version,
  ownerHandle,
}: {
  name: string;
  version: string;
  ownerHandle?: string;
}) {
  const [summary, setSummary] = useState<string | null>();
  const item = { name, ownerHandle };
  const getHref = usePluginRouteLinks(ownerHandle ? [item] : []);
  useEffect(() => {
    let active = true;
    void fetchPackageVersion(name, version, { viewerMode: "anonymous" }).then((result) => {
      if (!active) return;
      const pkg = result?.package;
      const release = result?.version;
      const description =
        pkg?.name === name &&
        (pkg.family === "code-plugin" || pkg.family === "bundle-plugin") &&
        release?.version === version
          ? release.pluginManifestSummary?.manifestIdentity?.description
          : null;
      setSummary(typeof description === "string" ? description.trim() || null : null);
    });
    return () => {
      active = false;
    };
  }, [name, version]);
  return (
    <>
      {summary === undefined ? (
        <p role="status">Loading plugin summary…</p>
      ) : (
        <p>{summary ?? "No summary is available for this release."}</p>
      )}
      {ownerHandle && (
        <div className="flex justify-end pt-4">
          <Button asChild variant="primary">
            <a href={getHref(item)} target="_blank" rel="noopener noreferrer">
              View plugin
            </a>
          </Button>
        </div>
      )}
    </>
  );
}

export function TemplatePluginDependency({ name, version }: { name: string; version: string }) {
  return (
    <TemplateDependencyIdentity kind="plugin" packageRef={name}>
      {(label, identity) => (
        <Dialog>
          <DialogTrigger asChild>
            <button type="button" className="template-catalog-row">
              {label}
              <ChevronRight className="template-catalog-chevron" aria-hidden="true" />
            </button>
          </DialogTrigger>
          <TemplateCapabilityDialog
            title={identity?.displayName || name}
            icon={
              <MarketplaceIcon
                kind="plugin"
                label={name}
                imageUrl={identity?.icon}
                publisherFallback={identity?.owner}
                tone="muted"
              />
            }
            subtitle={
              identity && (
                <DialogDescription className="inline-flex items-center gap-1">
                  @{identity.owner.handle}
                  {identity.owner.official && <OfficialBadge iconOnly size={14} />}
                </DialogDescription>
              )
            }
          >
            <PluginPreviewBody
              key={version}
              name={name}
              version={version}
              ownerHandle={identity?.owner.handle ?? parseScopedPackageName(name)?.scope.slice(1)}
            />
          </TemplateCapabilityDialog>
        </Dialog>
      )}
    </TemplateDependencyIdentity>
  );
}
