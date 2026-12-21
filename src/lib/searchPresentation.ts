import { isEffectivelyOfficialSkill } from "../../convex/lib/badges";
import { officialBrandMatch } from "../../convex/lib/officialBrand";
import { hasOfficialBadge, isSkillOfficial } from "./badges";
import { displayPluginPackageName } from "./pluginRoutes";
import type { UnifiedResult } from "./useUnifiedSearch";

export function isOfficialResult(result: UnifiedResult) {
  switch (result.type) {
    case "plugin":
      return result.plugin.isOfficial;
    case "template":
      return result.template.isOfficial;
    case "skill":
      return isEffectivelyOfficialSkill(result.skill, result.owner);
    case "creator":
      return result.creator.official === true;
    default:
      return false;
  }
}

export function showResultBadge(result: UnifiedResult) {
  switch (result.type) {
    case "plugin":
      return hasOfficialBadge(result.plugin.isOfficial, result.plugin.ownerOfficial);
    case "template":
      return hasOfficialBadge(result.template.isOfficial, result.template.ownerOfficial);
    case "skill":
      return hasOfficialBadge(isSkillOfficial(result.skill), result.owner?.official);
    case "creator":
      return result.creator.official === true;
    default:
      return false;
  }
}

export function findOfficialBrand<T extends UnifiedResult>(query: string, results: readonly T[]) {
  let typo: { result: T; label: string; typo: boolean } | undefined;
  for (const result of results) {
    if (!isOfficialResult(result)) continue;
    const names =
      result.type === "plugin"
        ? [
            result.plugin.displayName,
            result.plugin.runtimeId,
            displayPluginPackageName(result.plugin.name),
            result.plugin.ownerHandle,
          ]
        : result.type === "skill"
          ? [result.skill.displayName, result.skill.slug, result.ownerHandle]
          : result.type === "creator"
            ? [result.creator.displayName, result.creator.handle]
            : [];
    for (const label of names) {
      if (!label) continue;
      const match = officialBrandMatch(query, label);
      if (match === "exact") return { result, label, typo: false };
      if (match === "typo" && !typo) typo = { result, label, typo: true };
    }
  }
  return typo;
}
