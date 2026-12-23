#!/usr/bin/env bash
# One operator at a time; run preview for both families and review it before apply.
set -euo pipefail

usage() {
  echo 'Usage: bash scripts/backfill-plugin-links.sh preview|apply|verify DEPLOYMENT code-plugin|bundle-plugin [CURSOR]' >&2
  exit 2
}
[[ $# -ge 3 && $# -le 4 ]] || usage
phase=$1 deployment=$2 family=$3 cursor=${4:-}
case "$family" in code-plugin|bundle-plugin) ;; *) usage ;; esac
[[ -n $deployment ]] || usage
case "$phase" in
  preview|verify) options='{"dryRun":true}' ;;
  apply)
    [[ ${CONFIRM_PLUGIN_LINKS:-} == backfill-plugin-links ]] || { echo 'Set CONFIRM_PLUGIN_LINKS=backfill-plugin-links after reviewing the dry run.' >&2; exit 2; }
    options='{"dryRun":false,"confirm":"backfill-plugin-links"}' ;;
  *) usage ;;
esac

while :; do
  # If a request fails or the terminal is interrupted, retry this input cursor.
  printf 'phase=%s deployment=%s family=%s input-cursor=%s\n' "$phase" "$deployment" "$family" "$cursor" >&2
  args=$(jq -nc --arg family "$family" --arg cursor "$cursor" --argjson options "$options" \
    '{family:$family,linksOnly:true,limit:5} + $options + (if $cursor == "" then {} else {cursor:$cursor} end)')
  page=$(bunx convex run --deployment "$deployment" --no-push migrations:runPluginManifestSummaryBackfillPage "$args")
  [[ -n "$page" ]] || { echo 'Empty response; stopping.' >&2; exit 1; }
  printf '%s\n' "$page" | jq -c .
  # Missing/inactive latest pointers are expected. An unreadable manifest (or a
  # failed reconstruction of an absent legacy summary) cannot be called verified.
  jq -e '(.linkReadFailures // [] | length) == 0 and .skippedMissingManifest == 0 and
    .skippedBundleSummaryReadErrorReleases == 0 and .skippedSkillMarkdownReadErrorReleases == 0' <<<"$page" >/dev/null || exit 1
  if [[ $phase == verify ]]; then jq -e '.changedReleases == 0' <<<"$page" >/dev/null || exit 1; fi
  if jq -e '.isDone == true' <<<"$page" >/dev/null; then break; fi
  next=$(jq -er '.continueCursor | select(length > 0)' <<<"$page")
  [[ $next != "$cursor" ]] || { echo 'Cursor did not advance; stopping.' >&2; exit 1; }
  cursor=$next
  sleep 1
done
