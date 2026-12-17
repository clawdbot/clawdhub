import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../../convex/_generated/api";
import { convexHttp } from "../convex/client";
import { parseScopedPackageName } from "../lib/pluginRoutes";
import { MarketplaceIcon } from "./MarketplaceIcon";
import { OfficialBadge } from "./OfficialBadge";

type Kind = "plugin" | "skill";

async function lookup(kind: Kind, ref: string) {
  const scoped = parseScopedPackageName(ref);
  const ownerHandle = scoped?.scope.slice(1);
  if (kind === "plugin") {
    const result = await convexHttp.query(api.packages.getByName, { name: ref });
    const pkg = result?.package;
    const owner = result?.owner;
    if (
      !pkg ||
      pkg.name !== ref ||
      (pkg.family !== "code-plugin" && pkg.family !== "bundle-plugin") ||
      !owner?.handle ||
      (ownerHandle && owner.handle !== ownerHandle)
    )
      return null;
    return { displayName: pkg.displayName, icon: pkg.icon, owner };
  }
  const slug = scoped?.name ?? ref;
  const result = await convexHttp.query(api.publicSkillPage.getBySlug, {
    slug,
    ...(ownerHandle && { ownerHandle }),
  });
  const skill = result?.skill;
  const owner = result?.owner;
  if (
    !skill ||
    skill.slug !== slug ||
    !owner?.handle ||
    (ownerHandle && owner.handle !== ownerHandle)
  )
    return null;
  return {
    displayName: skill.displayName,
    icon: "icon" in skill ? skill.icon : null,
    owner,
    skill,
  };
}

/** Anonymous catalog decoration; the manifest ref remains the source for previews and installs. */
export function TemplateDependencyIdentity({
  kind,
  packageRef,
  children,
}: {
  kind: Kind;
  packageRef: string;
  children?: (label: ReactNode, identity: Awaited<ReturnType<typeof lookup>>) => ReactNode;
}) {
  const element = useRef<HTMLSpanElement>(null);
  const [identity, setIdentity] = useState<Awaited<ReturnType<typeof lookup>>>(null);
  useEffect(() => {
    let active = true;
    const load = () => {
      void lookup(kind, packageRef).then(
        (value) => {
          if (active) setIdentity(value);
        },
        () => {
          /* The declared ref still identifies this row. */
        },
      );
    };
    // Large manifests should not fetch every catalog page just to paint the first screen.
    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(
            (entries) => {
              if (active && entries.some((entry) => entry.isIntersecting)) {
                observer?.disconnect();
                load();
              }
            },
            { rootMargin: "200px" },
          );
    if (observer && element.current) observer.observe(element.current);
    else load();
    return () => {
      active = false;
      observer?.disconnect();
    };
  }, [kind, packageRef]);
  const label = (
    <span ref={element} className="template-catalog-dependency" title={packageRef}>
      <MarketplaceIcon
        kind={kind}
        label={packageRef}
        imageUrl={identity?.icon}
        skill={identity?.skill}
        publisherFallback={identity?.owner}
        tone="muted"
      />
      <span className="template-catalog-row-text">
        <strong>{identity?.displayName || packageRef}</strong>
      </span>
      {identity && (
        <span className="template-catalog-creator">
          <span aria-hidden="true">/</span> <span>@{identity.owner.handle}</span>
          {identity.owner.official && <OfficialBadge iconOnly size={14} />}
        </span>
      )}
    </span>
  );
  return children ? children(label, identity) : label;
}
