# A past CI failure that cannot be rerun

Read this file in Phase 0 when the problem is a CI job that already failed and you cannot rerun it on demand: the runner is shared, the trigger is gone, a rerun is someone else's call, or a rerun would not hit the same conditions. The signal is a saved record, so Phase 1 reads what the job left behind instead of building a loop.

When the same job fails again and again and you can rerun it, this is not your branch: use `references/flaky.md`, or `references/regression.md` when it started at a known change.

## 1. Secure the evidence a retry destroys

Do this before any analysis. A retry, by you or by anyone else, can recreate the job's container, clear its workspace and overwrite its logs, and shared runners clean up on their own schedule.

1. List what exists and how long it lives: the job log (trace), the test-result files and other artifacts, the last passing run's trace for comparison, and — if your account or an operator can reach the runner — the workspace, the logs of the container or virtual machine the job ran in, the scheduler's host view, and the host's own logs for that time (system log, kernel messages, container runtime, out-of-memory kills, disk and memory figures).
2. Copy what you can reach to a fresh `mktemp` path. Ground rule 4 applies: logs and workspaces can hold tokens.
3. Many CI accounts can only read job traces and artifacts, not runner host logs, container logs, or the scheduler's host record. Do not stop on that gap: ask the runner operator once with your question tool for the unreachable host, container, or scheduler records (naming each item and which retry would destroy it), and continue with the job-trace fallback in section 3 and the passing-run comparison in section 4.
4. Write down what was already gone or unreachable when you arrived. It bounds what the diagnosis can claim.

The commands depend on the CI system and the container runtime. Use the system's own interface or command-line tool, look each command up on the machine (`--help`), and never guess a flag.

## 2. Read the records

1. **The job log.** Read all of it, not only the last error. Find the first line that went wrong, the last line that went right, and their timestamps. Note where the log stops: a log that ends in the middle of a step, with no failure message from the test runner, points at something outside the tests (a killed process, a lost runner, a timeout from above).
2. **The test-result files.** Count what passed, failed, errored and never ran. Tests that never ran are as telling as tests that failed: a suite cut off partway is a different failure from a suite that finished with failures. Compare the list with a passing run of the same job when one exists.
3. **The exit status and who set it.** A test runner's own non-zero exit, a signal (for example a kill), and a status the CI system set for a timeout or a lost connection are three different stories.
4. **The job's definition at that commit.** The runner label or pool, the base image (and whether it uses a mutable tag such as `:latest` or `:22-slim` rather than a pinned digest), the resource limits, the timeout, and what the job shares with others (a cache, a workspace path, a port, a database, a container name).

## 3. What else ran on the same machine

On shared infrastructure this is usually the most telling probe, and the job's own log cannot show it.

1. Find which runner or host ran the job, from the job trace header or the CI system's record of the run.
2. List every job that ran on that runner or host in the window from the job's start to its failure, with start and end times, repository or pipeline, and what each one does:
   - **When you have scheduler or runner-host access:** read the scheduler's record for that runner or host directly.
   - **Job-trace fallback (when your account can only see job traces):** list recent jobs across the pipelines and repositories your account can read whose start and end timestamps overlap the failing job's `[start, failure]` window, and inspect each job's trace header or metadata:
     - When traces expose an individual runner or host ID, filter to that exact ID and piece the runner timeline together from those per-job start and end times.
     - When individual runner IDs are hidden and only a runner pool or tag is visible, keep matching jobs in a separate **pool/tag candidates (unknown host placement)** list — do not fold them into a same-machine timeline, because jobs in the same pool may have run on different hosts. Require confirmed host identity or direct evidence of a shared resource (such as a shared database, service, or external cache) before drawing same-machine collision conclusions about ports, local containers, disk, or memory.
     - State both blind spots explicitly: jobs in repositories you cannot read and host-level cron or maintenance tasks are missing (so no visible overlap does not prove the runner was idle), and pool/tag matches have unknown co-location (so time overlap alone does not prove two jobs shared a host).
3. Lay the failure's timestamps over that list. Look for a job that started, peaked or cleaned up just before the first bad line, and for anything the two jobs share: a fixed port, a container or network name, a workspace or cache path, a database or service, the disk, memory or CPU of the host.
4. Check the other direction: did the overlapping jobs fail too, at the same time? Several unrelated jobs failing together on one host points at the host. One job failing while its neighbors pass points at a specific collision or at the job itself.
5. Compare with history: the same job on the same runner without that neighbor, and on another runner. A failure that follows the neighbor or the runner, and not the commit, is infrastructure.

Each overlap is a hypothesis for Phase 3, with its prediction: "If job B's cleanup removed the shared container, the failure appears only in runs where B ends while A is in its test step."

## 4. Check for upstream drift outside the repository

When the same commit passed earlier and now fails with no repository change — or when a new failure hits code the commit never touched — suspect an upstream environment change outside the repo (a rebuilt base image behind a mutable tag, an OS package updated during setup, a hosted runner image update, or an unpinned tool/runtime).

1. **Compare base-image digests and runner image versions.** Read the resolved image digest (`sha256:...`) and runner image version/label from both the failing job's trace and the last passing run's trace. Do not rely on the tag name alone: a tag such as `debian:bookworm-slim` or `node:22` stays unchanged when the upstream digest moves.
2. **Compare installed packages and upgrade output.** Diff the package-install or upgrade output (`apt-get`, `apk`, `dnf`, `brew`, or language package managers) and any printed package or tool version lists (`dpkg -l`, `apk info -v`, `rpm -qa`, compiler/runtime versions) between the passing and failing traces. Look for a package, shared library, or CLI tool whose version moved in the failing run.
3. **Flip that one variable to confirm.** Where you can run a controlled probe (locally in a container or in a throwaway CI job), pin the passing run's base-image digest or package version on the failing commit — or run the failing digest/package version on the passing commit — keeping every other input unchanged. Form the Phase 3 prediction explicitly: "If base image `<new digest>` (or package `<pkg> <new version>`) caused the failure, pinning `<old digest>` (or `<pkg> <old version>`) makes the failing step pass."
4. **Record what was not logged.** If neither trace logs the resolved image digest or installed package versions, report that gap explicitly and propose logging them (and pinning image digests or lockfiles) so future drift is visible.

## 5. Decide what kind of failure it was

| What the records show | Points at |
|---|---|
| The test runner reported failing assertions, and the suite finished | The change under test, or a test that depends on order, time or data. Continue as a normal failing test, on a machine where you can rerun it |
| The log stops partway, tests never ran, the exit is a signal or a CI timeout | Something outside the tests: an out-of-memory kill, a full disk, a recreated or removed container, a lost runner, a job timeout |
| Connection, port, name or lock errors against something shared | A collision with an overlapping job |
| Several jobs on the same host failed in the same minutes | The host or a shared service |
| Same commit (or untouched code) fails after a base-image digest, runner image, or OS package version changed between passing and failing traces | Upstream environment drift outside the repository; pin the old digest or package version as a one-variable probe to confirm |

## 6. What the diagnosis can claim

A past failure analyzed from saved records alone reaches the tier Supported at best: the records point at a cause and nothing contradicts it. Say which record supports each claim, which records were missing or unreachable, and what was only inferred from timing. Two jobs overlapping in time is a correlation until a shared resource and a mechanism are named. When the overlap list was reconstructed from visible job traces rather than a scheduler host record, state both visibility limits explicitly: unseen repos or host jobs may be missing, and pool/tag-only matches have unknown host placement and cannot support a same-machine collision claim on timing alone.

Then say what would raise the tier: a rerun arranged with the overlapping job held back or deliberately started, a reproduction of the collision on a machine you control, the missing host or container logs, or — for upstream drift — flipping the single changed base-image digest or package version in a controlled run. When that one-variable probe flips pass and fail as predicted, the root cause reaches Confirmed. Offer any untested mitigation (removing a shared resource, pinning a digest or package version, adding a lock or resource limit) as a proposal, and mark it NOT VERIFIED until a run shows it.

## 7. Report

Include these fields when following `references/report.md`.

- Signal: each record with its path or link, its format, and how complete it is (whole, cut off at a time, or missing).
- The runner or host (or runner pool/tag with host placement marked unknown), the window, how overlapping jobs were gathered (scheduler record vs reconstructed from visible job traces, plus what pipelines or host activity were out of view), and the list of overlapping jobs with their times (keeping pool/tag candidates with unknown host placement separate from confirmed same-runner neighbors).
- When upstream drift was checked: the passing vs failing run links, their base-image digests (or runner image versions), and the installed-package or upgrade diff (or note that they were not logged).
- What was secured before a retry, what was already gone or unreachable, and what you asked for.
