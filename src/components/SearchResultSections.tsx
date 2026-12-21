import type { ReactNode } from "react";
import { isOfficialResult } from "../lib/searchPresentation";
import type { UnifiedResult } from "../lib/useUnifiedSearch";

export function SearchCorrection({ label }: { label?: string }) {
  if (!label) return null;
  return (
    <p className="search-correction">
      Showing results for <strong>{label}</strong>
    </p>
  );
}

export function SearchResultSections<T extends UnifiedResult>({
  results,
  children,
}: {
  results: T[];
  children: (rows: T[]) => ReactNode;
}) {
  const sections: Record<"Official" | "Community", T[]> = { Official: [], Community: [] };
  for (const row of results) sections[isOfficialResult(row) ? "Official" : "Community"].push(row);
  return (
    <div className="search-results-sections">
      {Object.entries(sections).map(([title, rows]) =>
        rows.length > 0 ? (
          <section key={title} className="search-results-section" aria-label={title}>
            <h2 className="search-results-section-title">{title}</h2>
            <div className="results-list">{children(rows)}</div>
          </section>
        ) : null,
      )}
    </div>
  );
}
