# Shared installer-only qualification binding. Sourced after script_dir is set.
# SkillSpector 2.13.7 and evidence-only judge input, with complete-bundle reading from openclaw/clawscan#231.
# Both native architectures and immutable index: runtime run 46527933418 (attempt 2).
# Verify the matching host and scanner-tools trees before installation.
qualified_source_commit=ab1b3e4918f6006da25e73b32da2e880e3be0edf
qualified_source_tree=b002ec55030b15c0781aa92c6ec2d97a2f2e26e9
qualified_runtime_tree=b2a30606b8e045254a197690a453efaf676e2b1b
qualified_runtime_image=ghcr.io/openclaw/clawscan-runtime@sha256:72c4c360b8761d190a60d873528c9e72748cc5a32b907e8dd51d30e7ca37ab53

select_clawscan_source() {
  default_commit=$(cat "$script_dir/clawscan-source-commit.txt")
  selected_commit=$default_commit
  # An explicit argument may select only the default or this qualified candidate.
  # In particular, an empty explicit argument is not a request for the default.
  if [ "$#" -ne 0 ]; then selected_commit=$1; fi
  case "$selected_commit" in
    *[!a-f0-9]*|'') echo 'ClawScan requires a full reviewed source commit' >&2; exit 1 ;;
  esac
  [ "${#selected_commit}" -eq 40 ] || { echo 'ClawScan source commit must be 40 hex characters' >&2; exit 1; }
  [ "$selected_commit" = "$default_commit" ] || [ "$selected_commit" = "$qualified_source_commit" ] || {
    echo 'ClawScan install source is not an approved candidate' >&2; exit 1;
  }
}

verify_clawscan_source() {
  [ "$(git -C "$1" rev-parse HEAD)" = "$selected_commit" ] || {
    echo 'ClawScan source revision mismatch' >&2; exit 1;
  }
  if [ "$selected_commit" = "$qualified_source_commit" ]; then
    source_status=$(git -C "$1" status --porcelain=v1 --untracked-files=all --ignored) || {
      echo 'Cannot verify qualified ClawScan source cleanliness' >&2; exit 1;
    }
    [ "$(git -C "$1" rev-parse 'HEAD^{tree}')" = "$qualified_source_tree" ] &&
    [ "$(git -C "$1" rev-parse HEAD:docker/clawscan-runtime)" = "$qualified_runtime_tree" ] &&
    [ -z "$source_status" ] || {
      echo 'Qualified ClawScan source must match its clean source and runtime trees' >&2; exit 1;
    }
  fi
}
