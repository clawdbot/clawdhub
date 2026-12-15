#!/usr/bin/env bash
# Called under the deployment lock before the push, after it, and after any restore.
set -euo pipefail
phase="$1"
skills_mode="$2"
github_mode="$3"
baseline="$RUNNER_TEMP/skills-sh-capabilities.json"

# Catalog and scan settings depend on operator controls, not just rollout mode.
# In production, test mode must stay as dark as off, but retain its exact mode.
skills="$(bunx convex run rolloutCapabilities:getPublicCapabilities --prod | jq -sceS \
  --arg skills_mode "$skills_mode" --arg github_mode "$github_mode" '
    select(length == 1) | .[0] |
    select(.environment == "production" and
      .githubSkillSync.mode == $github_mode and
      .githubSkillSync.selfServiceEnabled == ($github_mode == "production")) |
    .skillsSh |
    select(.mode == $skills_mode and .runtimeEnabled == ($skills_mode == "production")) |
    select(all(.discoveryEnabled, .writesEnabled, .publicCatalogEnabled, .scanPlanningEnabled, .scanAdmissionEnabled;
      type == "boolean" and ($skills_mode == "production" or . == false)))
  ')" || {
  echo "::error::Unexpected external skill rollout capabilities ($phase)." >&2
  exit 1
}

case "$phase" in
  capture) printf '%s\n' "$skills" > "$baseline" ;;
  paused) ;; # Both modes were checked against off, not the pre-maintenance state.
  verify) diff -u "$baseline" - <<< "$skills" ;;
  *) exit 1 ;;
esac
