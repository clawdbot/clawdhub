# ClawHub design audit

- Carapace: `v0.6.1`
- ClawHub commit: `2319080afe11fc5e3ccacc98e01eeb1b5b806507`
- Comparison base: `39f8bb765d82b65dd3041c920f600e77dddb1213`
- Generated: 2026-12-21T15:28:26.193Z
- Validation: passed

## Summary

- Errors: 7
- Warnings: 2
- Informational: 2
- Safe source fixes: 0

## Validation

- `bun run test:ui-contract`
- `bun run ci:static`
- `bun run ci:unit`
- `bun run ci:types-build`
- `bun run ci:playwright-smoke`

## Rendered routes

- `/`
- `/skills`
- `/plugins`

## Findings

### ERROR: `a11y/focus`

- Evidence: [src/components/BrowseControls.tsx](../../src/components/BrowseControls.tsx#L53)
- Kind: mechanical
- Finding: The custom radio-chip group has no arrow-key navigation or roving tab stop. Native buttons do not supply radio-group keyboard behavior.
- Remediation: Implement the radio-group keyboard pattern using an established accessible primitive.
- Contract: `openclaw-design-audit/references/rubric.md#mechanical-rules`

### ERROR: `a11y/focus`

- Evidence: [src/components/BrowseControls.tsx](../../src/components/BrowseControls.tsx#L139)
- Kind: mechanical
- Finding: Choosing a sort option unmounts the focused button without restoring focus. The custom combobox also lacks arrow-key navigation.
- Remediation: Use the existing Select primitive or implement selection navigation and return focus to the trigger when closing.
- Contract: `openclaw-design-system/SKILL.md#interface-rules`

### ERROR: `a11y/focus`

- Evidence: [src/components/HomeAppsSection.tsx](../../src/components/HomeAppsSection.tsx#L277)
- Kind: mechanical
- Finding: App-category tabs lack arrow-key navigation and roving tabIndex. Their results also lack an associated tabpanel.
- Remediation: Implement complete tab keyboard behavior and connect tabs to a labelled results panel.
- Contract: `openclaw-design-audit/references/rubric.md#mechanical-rules`

### ERROR: `a11y/focus`

- Evidence: [src/components/HomeBringSkillsSection.tsx](../../src/components/HomeBringSkillsSection.tsx#L196)
- Kind: mechanical
- Finding: Audience tabs expose tab semantics but lack arrow-key navigation and roving tabIndex.
- Remediation: Implement the tab keyboard pattern while preserving the existing audience selection and panel.
- Contract: `openclaw-design-audit/references/rubric.md#mechanical-rules`

### ERROR: `a11y/focus`

- Evidence: [src/styles.css](../../src/styles.css#L16902)
- Kind: mechanical
- Finding: App-category tabs remove the focus outline. For the selected tab, subsequent selected-state rules override every remaining focus treatment, making keyboard focus invisible.
- Remediation: Provide a distinct focus-visible indicator using --oc-focus-ring, including on the selected tab.
- Contract: `openclaw-carapace/references/tokens.md#semantic-choices`

### ERROR: `component/state`

- Evidence: [src/components/BrowseControls.tsx](../../src/components/BrowseControls.tsx#L467)
- Kind: mechanical
- Finding: The category combobox advertises a listbox popup, but its controlled element is a radiogroup. Its custom radio buttons also lack arrow-key selection.
- Remediation: Implement a consistent accessible popup pattern with matching roles, selection state, and keyboard behavior.
- Contract: `openclaw-design-audit/references/rubric.md#mechanical-rules`

### ERROR: `theme/parity`

- Evidence: [src/styles.css](../../src/styles.css#L15568)
- Kind: mechanical
- Finding: The footer ecosystem label becomes difficult to read in light mode. Its transparent text fill uses a gradient derived from light-theme --ink and --ink-soft against the permanently dark footer; the supplied light screenshots confirm the contrast loss.
- Remediation: Derive the label colors from the footer's dark-surface text roles rather than page-theme aliases.
- Contract: `openclaw-carapace/references/tokens.md#semantic-choices`

### WARNING: `component/state`

- Evidence: [src/components/HomeListingSection.tsx](../../src/components/HomeListingSection.tsx#L622)
- Kind: mechanical
- Finding: Catalog-view tabs implement keyboard navigation but have no associated tabpanel or aria-controls relationship.
- Remediation: Connect the tabs to a labelled results panel, or review whether filter-button semantics better describe this control.
- Contract: `openclaw-design-system/SKILL.md#interface-rules`

### WARNING: `theme/parity`

- Evidence: [src/styles.css](../../src/styles.css#L16080)
- Kind: judgment
- Finding: The fixed home-page fade obscures active listing rows in both themes, visibly washing out rows in the supplied desktop and mobile captures.
- Remediation: Review the intentional fade so interactive listing content remains readable at the viewport edge.
- Contract: `openclaw-marketing-pages/references/page-patterns.md#responsive-checks`

### INFO: `copy/clarity`

- Evidence: [src/components/HomeListingSection.tsx](../../src/components/HomeListingSection.tsx#L75)
- Kind: judgment
- Finding: “Listings took a coffee break” and “Quiet shelf” make failure and empty-state headings less explicit.
- Remediation: Consider direct headings that distinguish loading failure from an empty result.
- Contract: `openclaw-brand/references/identity.md#voice`

### INFO: `layout/card-overuse`

- Evidence: [src/routes/skills/-SkillsResults.tsx](../../src/routes/skills/-SkillsResults.tsx#L201)
- Kind: judgment
- Finding: Skills pagination wraps the shared Load more button in another card, creating heavier chrome than plugin pagination.
- Remediation: Consider a consistent unframed pagination treatment using the existing Button primitive.
- Contract: `openclaw-design-system/SKILL.md#interface-rules`
