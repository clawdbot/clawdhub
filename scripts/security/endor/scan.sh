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
cgroup_oom_counters() {
  if [ -r /sys/fs/cgroup/memory.events ]; then
    awk '
      $1 == "oom" { cap = $2; has_cap = 1 }
      $1 == "oom_kill" { kill = $2; has_kill = 1 }
      END { if (has_cap && has_kill) printf "oom %s %s\n", cap, kill }
    ' /sys/fs/cgroup/memory.events
  elif [ -r /sys/fs/cgroup/memory/memory.failcnt ] && [ -r /sys/fs/cgroup/memory/memory.oom_control ]; then
    cap=$(cat /sys/fs/cgroup/memory/memory.failcnt)
    kill=$(awk '$1 == "oom_kill" { print $2 }' /sys/fs/cgroup/memory/memory.oom_control)
    if [ -n "$cap" ] && [ -n "$kill" ]; then
      printf 'failcnt %s %s\n' "$cap" "$kill"
    fi
  fi
}
oom_before=$(cgroup_oom_counters || true)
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
# Container-cap OOM evidence: Linux increments oom_kill on host-wide OOM kills
# too, even when this container is below memory.max. Require both the cgroup
# cap counter (v2 memory.events oom, or v1 memory.failcnt) and oom_kill to
# increase on a failing exit so transient host pressure stays retryable.
if [ "$status" != "0" ] && [ "$status" != "128" ] && [ -n "$oom_before" ]; then
  oom_after=$(cgroup_oom_counters || true)
  if [ -n "$oom_after" ]; then
    read -r cap_kind_before cap_before kill_before <<EOF || true
$oom_before
EOF
    read -r cap_kind_after cap_after kill_after <<EOF || true
$oom_after
EOF
    if [ -n "${cap_kind_before:-}" ] && [ "$cap_kind_before" = "${cap_kind_after:-}" ]; then
      case "$cap_before:$cap_after:$kill_before:$kill_after" in
        *[!0-9:]* | :* | *: | *::*) ;;
        *)
          if [ "$cap_after" -gt "$cap_before" ] && [ "$kill_after" -gt "$kill_before" ]; then
            echo "Endor OOM-killed (cgroup $cap_kind_after $cap_before->$cap_after oom_kill $kill_before->$kill_after)" >&2
          fi
          ;;
      esac
    fi
  fi
fi
# A successful scan with no findings can emit nothing; the worker requires JSON.
# Endor's 128 means policy findings; analysis failures must still fail the scanner.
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
