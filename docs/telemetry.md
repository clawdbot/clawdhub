---
summary: "Install telemetry and install source labels sent to ClawHub, and how to opt out."
read_when:
  - Working on telemetry / privacy controls
  - Questions about what data is collected
---

# Telemetry

ClawHub uses minimal telemetry to compute aggregate skill and plugin install counts. There are
two separate signals:

- An install event, sent after an install completes. It requires a ClawHub login.
- An install source label, added by OpenClaw to the request that downloads a plugin package. It
  does not require a login. See [Install source labels](#install-source-labels).

Both are turned off by the same setting. See [How to disable telemetry](#how-to-disable-telemetry).

## When install events are collected

An install event is only sent when:

- You are logged in in the CLI.
- You complete `clawhub install <skill>`, an update that replaces a skills.sh
  catalog skill through `clawhub update`, or an authenticated
  `openclaw plugins install clawhub:<package>` install. OpenClaw `2026.11.5` and
  later can omit the prefix and still report the ClawHub install.
- Telemetry is **not disabled** (see “How to disable” below).

If you are not logged in, no install event is sent. OpenClaw can still add an install source label
to a plugin download.

## What we collect

After a skill or plugin has installed and its local install record has been persisted, the CLI
sends one best-effort install event.

The event includes:

- The installed skill slug or canonical plugin package name.
- `version`: the installed version, when known.
- Skill events may also include the publisher handle, source reference and kind,
  repository, repository-relative source path, source URL, canonical reference,
  scan status, and trust label, when available.

### What we do _not_ collect

- No local filesystem paths or identifiers derived from local folder paths.
  A repository-relative source path identifies the skill within its source repository.
- No file contents.
- No per-run logs, prompts, or other CLI output.

## Install counts

For skills, ClawHub maintains:

- `installsAllTime`: unique users who have reported at least one CLI install for the skill.
- `installsCurrent`: unique users who have reported an install and have not deleted their
  telemetry.

Install events record presence, not a snapshot of your installed skills.
Uninstalling does not send telemetry or decrement counts, and `clawhub sync`
does not reconcile removals. Legacy snapshot reports also only add reported
installs; omitted skills are not removed from the counts.

The server discards skills.sh install events; they do not increment native
ClawHub skill counters.

For plugins, ClawHub counts the first successful install reported by each user and package.
Repeated installs and updates refresh the recorded version without increasing the aggregate
install count.

## Install source labels

When OpenClaw installs a plugin from ClawHub, it adds an `installSource` query parameter to the
package download request. The label names the OpenClaw surface where the install started, so that
ClawHub can count how many plugin installs begin in each place:

| Label                 | Where the install started                                     |
| --------------------- | ------------------------------------------------------------- |
| `openclaw-control-ui` | The Plugins page in the Control UI.                           |
| `openclaw-chat`       | A chat, from a plugin card or because the agent installed it. |
| `openclaw-cli`        | `openclaw plugins install`.                                   |
| `openclaw-welcome`    | The first-run welcome chat, from a card or the agent.         |

The label is sent whether or not you are logged in. It is the only thing added to the request: no
user, device, session, or conversation identifier is sent with it. Updates, other OpenClaw install
paths, and requests from other clients carry no label. ClawHub ignores a missing or unrecognized
label and serves the download as usual.

For each labelled download, ClawHub keeps aggregate counts per label and per plugin.
To suppress duplicates, it derives a short-lived key from the signed-in account ID
or, for an unauthenticated request, the verified IP address. New download keys are
scoped to an artifact and UTC day. Source keys are separate and scoped to one
label and UTC day, so several plugins can count once toward a label's daily total.

These hashes are pseudonymous, not anonymous. The counting tables do not store raw
IP addresses. The daily cleanup job prunes old keys on a 14-day UTC bucket schedule;
aggregate counts contain no key. Older keys written before this change lacked this
scoping and expire on the existing schedule. Operational rate limits are separate
from these counts.

Because deduplication is per UTC day, these are counts of daily activity rather than of distinct
people. The same setup counts again on a later day, several setups behind one IP address count once
per day, and a download is counted even if the install later fails.

## Transparency + user controls

Everyone only sees **aggregated install counters**.

Deleting your account also deletes your telemetry data and removes its contribution from install
counters.

## How to disable telemetry

Set the environment variable:

```bash
export CLAWHUB_DISABLE_TELEMETRY=1
```

With this set, the CLI will not send install telemetry, and OpenClaw will not add an install source
label to plugin downloads. The download itself is still counted as an ordinary package download.
