# Public OG routes

`/og/skill`, `/og/plugin`, and `/og/profile` may fetch live metadata when the
query string does not already include display fields.

Those metadata fetches abort after 1.5s, matching trusted OG image fetches in
`fetchImageDataUrl`. The deadline covers transport and JSON decode, not only
response headers. A hung public API or Convex query must not stall the card.

Plugin cards show the publisher handle alone, prefer the plugin icon, and show
only the registry scan status (package first, then verification). Never attach
an audit result to caller-supplied identity or copy. A package version does not
pin its scan or icon: cache complete cards for five minutes, not a year, and
avoid caching missing results or failed plugin icon loads.
