---
summary: "Internal routing contract for skill slugs, OpenClaw extension aliases, and plugin package URLs."
read_when:
  - Changing web slug redirects
  - Adding or renaming official OpenClaw extensions
  - Debugging skill/plugin URL collisions
  - Updating package or skill detail routes
---

# Slug routing

ClawHub has two extension-like registries today:

- Skills, backed by the skill registry and canonical owner/slug pages.
- Plugins, backed by package names and canonical package pages.

The web router deliberately makes both feel close, but it does not collapse the
two namespaces into one database object. The route resolver decides whether a
request is a skill slug, an official OpenClaw plugin alias, or a package route.

## Canonical URLs

Publisher profiles:

- Canonical page: `/<handle>`
- Legacy compatibility pages: `/user/<handle>`, `/p/<handle>`, `/u/<handle>`,
  and `/orgs/<handle>` redirect to `/<handle>`
- A bare `/<handle>` identifies a publisher. An extension alias or matching
  skill name must not capture an existing publisher profile.

Skills:

- Canonical page: `/<owner>/skills/<slug>`
- Legacy compatibility page: `/<owner>/<slug>` redirects to
  `/<owner>/skills/<slug>`
- Security audit page: `/<owner>/skills/<slug>/security-audit`
- Legacy security audit page: `/<owner>/<slug>/security-audit` redirects to
  `/<owner>/skills/<slug>/security-audit`
- Legacy scanner pages: `/<owner>/<slug>/security/:scanner` and
  `/<owner>/skills/<slug>/security/:scanner` redirect to
  `/<owner>/skills/<slug>/security-audit`
- API detail: `/api/v1/skills/<slug>`

Plugins:

- Canonical detail: `/plugins/<id>` for a verified unique official plugin,
  `/<publisher>/plugins/<id>` for an unambiguous community ID. An existing
  package path has priority over a new ID alias. Where resolution is ambiguous,
  retain the package path instead of selecting a winner.
- Old `/<publisher>/plugins/<package>` links use a 301 to the verified detail,
  preserving query and fragment. Release and install selectors remain package-based.
- Legacy readable scoped page: `/plugins/@scope/name`
- Encoded compatibility page: `/plugins/%40scope%2Fname`
- Security audit page: `/<publisher>/plugins/<slug>/security-audit`
- Legacy readable scoped security page: `/plugins/@scope/name/security-audit`
- Encoded security compatibility page: `/plugins/%40scope%2Fname/security-audit`
- Legacy scanner pages redirect to the corresponding plugin security audit page.

Bare `/<handle>` routes are profile routes after static routes have won precedence.

Encoded compatibility routes are npm-style package-name routes. They redirect
with `308` to the readable scoped route so the address bar shows
`/openclaw/plugins/codex`, not `/plugins/%40openclaw%2Fcodex`.

## Official catalog detail URLs

The short catalog paths render detail **in place**. The address bar retains the
requested path, query and fragment. Canonical and social metadata use the short
URL for official plugins; skills and Templates retain publisher-qualified metadata. A missing, ambiguous or wrong-family match
returns HTTP 404, with no community fallback or private submission preview.

- `/plugins/<id>` selects the public official plugin by exact runtime ID, not
  by package basename. Its releases and files use the resolved stored name.
- `/skills/<slug>` requires one official public skill at that slug. Only if
  there is no exact official match may a historical alias name one such skill.
- `/templates/<slug>` uses the official Template namespace: the exact
  `@openclaw/<slug>` Template from the active, currently Official OpenClaw org.

Static publish routes, scoped package compatibility links, and nested audit
and scanner redirects retain their existing behavior. These shortcuts do not
change installation or publication identity.

## Official OpenClaw aliases

Official OpenClaw extension aliases live in
`src/lib/openClawExtensionSlugs.ts`. Each alias maps to one package name:

```ts
codex -> @openclaw/codex
anthropic -> @openclaw/anthropic-provider
kimi -> @openclaw/kimi-provider
kimi-coding -> @openclaw/kimi-provider
```

These aliases come from the OpenClaw extension inventory. Include the folder
slug, package slug, and any user-facing plugin alias when they differ.

For every official alias, these URLs redirect to the canonical plugin page:

- `/openclaw/<alias>`
- `/@openclaw/<alias>`

Example:

```text
/openclaw/codex -> /openclaw/plugins/codex
/@openclaw/codex -> /openclaw/plugins/codex
```

## Route precedence

The effective precedence is:

1. Static app routes win first, such as `/search`, `/settings`, `/plugins`, and
   `/api/...`.
2. A top-level path resolves a publisher profile or returns not found. It is
   not an ownerless skill or plugin shortcut.
3. `/openclaw/<alias>` and `/@openclaw/<alias>` support the historical OpenClaw
   extension aliases.
4. Other `/:owner/:slug` paths are legacy skill routes and redirect to
   `/:owner/skills/:slug`. An unsupported `@scope` returns not found.
5. `/:owner/plugins/:slug` is the canonical publisher plugin route. Explicit
   scopes on `/plugins/@scope/name` and encoded equivalents remain explicit.
6. `/plugins/<id>` resolves only an exact, public official plugin runtime ID.
   Never select a mapped extension, package basename, skill, or community plugin
   here. A missing or ambiguous official match returns HTTP 404. The legacy
   `/packages/<name>` compatibility route also supports official skill slugs
   and historical skill aliases. Nested audits and scanner routes follow the
   same selection as their parent, preserving the query string.

For example `/plugins/composio-slack` displays `/composio/plugins/slack` in place;
`/plugins/slack` names the official `slack` plugin instead. The ID is the
shortcut, not the package name or an ownership claim. A personal badge does
not confer official status on its packages. Explicit publisher URLs never
follow a different publisher's shortcut.

ClawHub install metadata uses the same official lookup. Clients request
subsequent versions, files, integrity data and downloads by the stored package
name in the response. Do not use a shortcut for writes. OpenClaw's built-in
plugin selection still runs before registry resolution.

Publisher handle creation and rename paths reserve the full official alias set.
This prevents new profiles from taking over those top-level plugin shortcuts.

## Collision policy

Do not make every `/:owner/:slug` path a universal package route. Owners can
have skills and plugins, and skill slugs are scoped to the publisher. Package names have separate npm-like semantics. Publisher plugin
routes must include the `plugins` segment.

Unknown top-level slugs return not found. Unknown `@scope/name` owner routes
return not found unless a dedicated package route handles them under
`/:owner/plugins/...` or the legacy `/plugins/...` compatibility routes.

Skill write paths must reject platform and trust-signal namespace squatting.
Exact route/brand/role words are reserved, and slugs that start or end with
protected affixes such as `openclaw-`, `-openclaw`, `official-`, or
`-official` are blocked unless an internal/admin path explicitly bypasses the
reserved list for a controlled migration.

Rename and merge preserve historical slugs as aliases in the owning publisher's
namespace. Historical aliases are not quota-limited because they do not reserve
names across other publishers. Collision checks still prevent two skills or
aliases from claiming the same slug within one publisher namespace.
The one-shot merge mutation keeps a separate operational ceiling on aliases it
can rewrite in one transaction; larger histories require a batched migration.

Owner-initiated unpublishes must not reserve a slug forever. When an owner
soft-deletes a skill, the slug remains reserved for 30 days so they can restore
or republish accidental deletes. After that TTL, availability checks may show
the slug as claimable and the next publish by another owner lazily moves the old
hidden row to an internal `__unpublished_<skill-id>` slug before creating the new
skill. That internal namespace must remain outside the public slug validator and
the release path must collision-check both skill slugs and historical aliases
before patching the hidden row. The audit actor for a lazy release is the caller
who triggered the post-expiry claim; the previous owner is preserved in audit
metadata. The release path may honor a stored reservation timestamp only while
the current hide provenance is still owner-initiated (`hiddenBy === ownerUserId`).
Moderator/security hides are not owner unpublishes and do not expire.

## Bare skill slug lookups

An unscoped skill request, such as `/api/v1/skills/<slug>` or
`clawhub install <slug>`, names no publisher. It may resolve only when one
skill is the clear match across every publisher that uses the slug.

The lookup reads a bounded page of skill rows and historical aliases for the
slug, including hidden and deleted rows. When either page has more rows than
the bound, the candidate set is incomplete: treat the slug as ambiguous and
return the ambiguous-slug response, never a skill chosen from the partial page.
A later publisher's row may sit past the bound. An owner-qualified request
still resolves that owner's skill. The official-only web shortcut
(`resolveOfficialSkillShortcut`) follows the same rule and continues past the
bound with a cursor instead of guessing.

The cost is that a slug whose stored history exceeds the bound answers as
ambiguous even when only one live skill remains, so callers must add the owner.

## Adding an official extension

When OpenClaw ships a new extension:

1. Add all expected aliases to `src/lib/openClawExtensionSlugs.ts`.
2. Keep every alias lowercase.
3. Map aliases to the npm package name, usually `@openclaw/<package>`.
4. Add folder, package, and common short aliases when they differ.
5. Run the slug and package route tests.
6. Live-test the route matrix against production after deploy.

The route tests should cover:

- `/<handle>` remains a publisher route even when the handle matches an extension alias.
- `/openclaw/<alias>` redirects to `/openclaw/plugins/<package>`.
- `/@openclaw/<alias>` redirects to `/openclaw/plugins/<package>`.
- `/plugins/%40openclaw%2F<package>` redirects to
  `/openclaw/plugins/<package>`.
- `/plugins/@openclaw/<package>` redirects to `/openclaw/plugins/<package>`.
- `/openclaw/plugins/<package>` reaches the same plugin after any detail redirect.
- Security routes keep the same canonical publisher plugin URL behavior.
