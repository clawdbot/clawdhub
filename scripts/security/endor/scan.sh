#!/bin/sh
set -eu
if [ "$#" -ne 3 ]; then
  echo "Usage: clawhub-endor-scan TARGET SOURCE_URL TAGS" >&2
  exit 2
fi
target=$1
source_url=$2
tags=$3
# The worker mounts the normalized package read-only. All writes stay in the container.
if [ ! -f "$target/package.json" ]; then
  echo "Endor requires package.json at the target root" >&2
  exit 1
fi
if [ -n "$(find "$target" -name .npmrc -print -quit)" ]; then
  echo "Endor cannot safely scan targets containing .npmrc" >&2
  exit 1
fi
export NPM_CONFIG_IGNORE_SCRIPTS=true
export YARN_IGNORE_PATH=1
export YARN_IGNORE_SCRIPTS=true
resolver_bin=$(mktemp -d)
resolver_path=$PATH
if ! env_executable=$(command -v env); then
	echo "Endor runtime is missing env" >&2
	exit 1
fi
if ! npm_executable=$(command -v npm); then
	echo "Endor runtime is missing npm" >&2
	exit 1
fi
if ! yarn_executable=$(command -v yarn); then
	echo "Endor runtime is missing Yarn Classic" >&2
	exit 1
fi
case "$env_executable:$npm_executable:$yarn_executable" in
	/*:/*:/*) ;;
	*)
		echo "Endor runtime tool paths must be absolute" >&2
		exit 1
		;;
esac
resolver_home="$resolver_bin/home"
mkdir "$resolver_home"
write_resolver_shim() {
	shim_name=$1
	shim_executable=$2
	cat > "$resolver_bin/$shim_name" <<EOF
#!/bin/sh
exec "$env_executable" -i \
	HOME="$resolver_home" \
	PATH="$resolver_path" \
	NPM_CONFIG_IGNORE_SCRIPTS=true \
	YARN_CACHE_FOLDER="$resolver_home/yarn-cache" \
	YARN_IGNORE_PATH=1 \
	YARN_IGNORE_SCRIPTS=true \
	"$shim_executable" "\$@"
EOF
	chmod 755 "$resolver_bin/$shim_name"
}
write_resolver_shim npm "$npm_executable"
write_resolver_shim yarn "$yarn_executable"
# Fail before scanning if the mount cannot execute our credential-isolating shims.
"$resolver_bin/npm" --version >/dev/null
"$resolver_bin/yarn" --version >/dev/null
export PATH="$resolver_bin:$PATH"
scan_root=$(mktemp -d)
cp -R "$target"/. "$scan_root"/
# Never reuse submitted Git hooks/config or installed dependencies.
find "$scan_root" \( -name .git -o -name node_modules \) -prune -exec rm -rf {} +
export GIT_CONFIG_COUNT=1
export GIT_CONFIG_KEY_0=safe.directory
export GIT_CONFIG_VALUE_0="$scan_root"
git -C "$scan_root" init -q -b main
# Persist the config so endorctl's own Git calls also run without hooks.
git -C "$scan_root" config core.hooksPath /dev/null
git -C "$scan_root" config user.name ClawScan
git -C "$scan_root" config user.email clawscan@example.invalid
git -C "$scan_root" add --all --force
git -C "$scan_root" commit -q --allow-empty -m "ClawScan scan snapshot"
git -C "$scan_root" remote add origin "$source_url"
cd "$scan_root"
# Cap-specific OOM evidence for this scan's own cgroup, cgroup v2 only.
# oom_kill alone is not enough: a host-wide OOM can kill a process in this
# container while it is below its memory cap and still increment oom_kill.
# The v2 memory.events "oom" counter only moves when this cgroup's own
# limit triggers an OOM, so terminal evidence requires both counters to
# move. Resolve the scan's own cgroup from /proc/self/cgroup. Cgroup v1
# is deliberately not evidence: memory.failcnt also increments on limit
# hits that recover through reclaim, so a later host-wide kill below the
# cap would look terminal, and a container-rooted controller mount makes
# the membership path unreliable to resolve. V1 kills stay retryable.
# Unreadable counters likewise mean no evidence and a retryable failure.
memory_counters() {
  while IFS=: read -r _ controllers cgroup_path; do
    case ",$controllers," in
      ,,)
        events="/sys/fs/cgroup${cgroup_path%/}/memory.events"
        if [ -r "$events" ]; then
          awk '$1 == "oom" { cap = $2 } $1 == "oom_kill" { kill = $2 }
               END { if (cap != "" && kill != "") print cap, kill }' "$events"
        fi
        return
        ;;
    esac
  done < /proc/self/cgroup
}
counters_before=$(memory_counters || true)
report=$(mktemp)
diagnostic=$(mktemp)
status_file=$(mktemp)
# Stream diagnostics so a timeout does not erase the last completed scan stage.
# Keep the scanner's status separately: POSIX pipelines return tee's status.
{
  status=0
  endorctl scan --exit-on-policy-warning=false --project-tags "$tags" --tags "$tags" --dependencies --languages=javascript,typescript --call-graph-languages=javascript,typescript --build=false --output-type=json --path "$scan_root" >"$report" || status=$?
  printf '%s\n' "$status" >"$status_file"
} 2>&1 | tee "$diagnostic" >&2
status=$(cat "$status_file")
# Emit the terminal outcome only when endorctl was SIGKILLed and both the
# cap counter and oom_kill moved during this scan: this container hit its
# own memory limit. The outcome travels on this wrapper's reserved exit
# code 75, never on stderr: scanner/plugin text shares stderr and could
# spoof a diagnostic line, but only this wrapper can choose the container
# exit code, and it does so only with counter proof. The stderr line below
# is an operator diagnostic only. A host-wide OOM below the cap moves
# oom_kill alone and stays a retryable failure, as does a bare SIGKILL
# (operator stop / daemon restart).
counters_after=$(memory_counters || true)
case "$counters_before" in *' '*) ;; *) counters_before='' ;; esac
case "$counters_after" in *' '*) ;; *) counters_after='' ;; esac
if [ "$status" -eq 137 ] && [ -n "$counters_before" ] && [ -n "$counters_after" ]; then
  cap_before=${counters_before%% *}
  kill_before=${counters_before##* }
  cap_after=${counters_after%% *}
  kill_after=${counters_after##* }
  case "$cap_before$kill_before$cap_after$kill_after" in
    '' | *[!0-9]*) ;;
    *)
      if [ "$cap_after" -gt "$cap_before" ] && [ "$kill_after" -gt "$kill_before" ]; then
        echo "Endor OOM-killed at container memory cap (cgroup cap $cap_before->$cap_after, oom_kill $kill_before->$kill_after)" >&2
        exit 75
      fi
      ;;
  esac
fi
# A successful scan with no findings can emit nothing; the worker requires JSON.
# Endor's 128 means policy findings; analysis failures must still fail the scanner.
# Every other endorctl status flattens to exit 1 here, including a scanner
# exit of 75 without counter proof, so 75 can never self-certify.
node - "$status" "$report" "$diagnostic" <<'JS'
const fs = require("node:fs");
const [status, reportPath, diagnosticPath] = process.argv.slice(2);
const diagnostic = fs.readFileSync(diagnosticPath, "utf8");
function fail(message) {
  console.error(message);
  process.exit(1);
}
if (status !== "0" && status !== "128") fail(`Endor exited ${status}`);
if (diagnostic.includes("ERROR ") || /\b[1-9][0-9]* (scan failure|call graph error)\(s\)/.test(diagnostic)) {
  fail("Endor reported one or more analysis errors");
}
const raw = fs.readFileSync(reportPath, "utf8");
// The worker validates the report shape.
process.stdout.write(raw === "" && status === "0" ? '{"all_findings":[]}' : raw);
JS
