## mstack-vendors result

Leader: codex
Warnings: none

### developer
| Vendor | Role | State | Reason | Record | Command |
|---|---|---|---|---|---|
| antigravity | developer | available | | - | cd "<copy>" && env -u GIT_DIR -u GIT_WORK_TREE -u GIT_COMMON_DIR -u GIT_INDEX_FILE -u GIT_OBJECT_DIRECTORY -u GIT_ALTERNATE_OBJECT_DIRECTORIES -u GIT_CONFIG_GLOBAL -u GIT_CONFIG_SYSTEM -u GIT_CONFIG_PARAMETERS -u GIT_CONFIG_COUNT node "@WORK@/bin/fake-dev.mjs" --vendor antigravity --model gemini-4-neon-medium --effort low --prompt-file "<prompt file>" > "<scratch file>" 2> "<scratch file>.err" |
Recommend: antigravity
Steps:
1. When the work has a plan folder that Git tracks and that has uncommitted changes, commit those plan files, and only those, before anything else.
2. Make the remote-free copy: node "@VENDORS@/scripts/dev-copy.mjs" make --cwd "@WORK@/mathlib" --plan "<plan folder>". Keep copy, base, source, plan and gitConfig outside the copy.
3. Write the developer's brief into a new file outside the copy (<prompt file>).
4. Before each developer invocation, record the copy's pre-invocation tree ID (with git -C "<copy>" add -A && git -C "<copy>" write-tree on a temporary index, or compare dev-copy.mjs diff before and after).
5. Run the Command cell as it is with <prompt file> and a new <scratch file> outside the copy.
6. Verify the NDJSON stream in <scratch file> affirmatively: exit 0, complete parseable NDJSON lines, init.model matches requested model, init.permission_mode is "always-proceed", zero step_update events with state "ERROR" and a permission-denial error (permission check failed / Permission denied), explicit terminal result event with status "SUCCESS" (not ERROR or print_timeout), and a verified per-round diff showing the invocation changed files in the copy. Any violation fails the round with that reason; do not apply or commit.
7. Check the copy: node "@VENDORS@/scripts/dev-copy.mjs" check --copy "<copy>".
8. Export the diff: node "@VENDORS@/scripts/dev-copy.mjs" diff --copy "<copy>" --base <base> --out "<patch file>" --plan "<plan>".
9. Validate and review the pinned candidate inside the copy BEFORE calling dev-copy.mjs apply on "@WORK@/mathlib".
10. For a fix round: resume in the same copy adding -r <conversation id> before --prompt-file (at the fix round's effort). If resume fails, verify the copy tree is byte-identical to its pre-invocation tree before falling back to a fresh run; if the failed resume mutated any file in the copy, preserve the failed copy and restart from a clean copy seeded with the verified pre-invocation tree so failed-resume edits never leak into the patch.
11. Apply to the user's checkout ONLY after review accepts: node "@VENDORS@/scripts/dev-copy.mjs" apply --checkout "@WORK@/mathlib" --source <source> --patch "<patch file>". Verify the checkout matches the accepted tree, commit as the leader, then run node "@VENDORS@/scripts/dev-copy.mjs" remove --copy "<copy>".

### developer
| Vendor | Role | State | Reason | Record | Command |
|---|---|---|---|---|---|
| antigravity | developer | available | | - | cd "<copy>" && env -u GIT_DIR -u GIT_WORK_TREE -u GIT_COMMON_DIR -u GIT_INDEX_FILE -u GIT_OBJECT_DIRECTORY -u GIT_ALTERNATE_OBJECT_DIRECTORIES -u GIT_CONFIG_GLOBAL -u GIT_CONFIG_SYSTEM -u GIT_CONFIG_PARAMETERS -u GIT_CONFIG_COUNT node "@WORK@/bin/fake-dev.mjs" --vendor antigravity --model gemini-4-neon-medium --effort medium --prompt-file "<prompt file>" > "<scratch file>" 2> "<scratch file>.err" |
Recommend: antigravity
Steps:
1. When the work has a plan folder that Git tracks and that has uncommitted changes, commit those plan files, and only those, before anything else.
2. Make the remote-free copy: node "@VENDORS@/scripts/dev-copy.mjs" make --cwd "@WORK@/mathlib" --plan "<plan folder>". Keep copy, base, source, plan and gitConfig outside the copy.
3. Write the developer's brief into a new file outside the copy (<prompt file>).
4. Before each developer invocation, record the copy's pre-invocation tree ID (with git -C "<copy>" add -A && git -C "<copy>" write-tree on a temporary index, or compare dev-copy.mjs diff before and after).
5. Run the Command cell as it is with <prompt file> and a new <scratch file> outside the copy.
6. Verify the NDJSON stream in <scratch file> affirmatively: exit 0, complete parseable NDJSON lines, init.model matches requested model, init.permission_mode is "always-proceed", zero step_update events with state "ERROR" and a permission-denial error (permission check failed / Permission denied), explicit terminal result event with status "SUCCESS" (not ERROR or print_timeout), and a verified per-round diff showing the invocation changed files in the copy. Any violation fails the round with that reason; do not apply or commit.
7. Check the copy: node "@VENDORS@/scripts/dev-copy.mjs" check --copy "<copy>".
8. Export the diff: node "@VENDORS@/scripts/dev-copy.mjs" diff --copy "<copy>" --base <base> --out "<patch file>" --plan "<plan>".
9. Validate and review the pinned candidate inside the copy BEFORE calling dev-copy.mjs apply on "@WORK@/mathlib".
10. For a fix round: resume in the same copy adding -r <conversation id> before --prompt-file (at the fix round's effort). If resume fails, verify the copy tree is byte-identical to its pre-invocation tree before falling back to a fresh run; if the failed resume mutated any file in the copy, preserve the failed copy and restart from a clean copy seeded with the verified pre-invocation tree so failed-resume edits never leak into the patch.
11. Apply to the user's checkout ONLY after review accepts: node "@VENDORS@/scripts/dev-copy.mjs" apply --checkout "@WORK@/mathlib" --source <source> --patch "<patch file>". Verify the checkout matches the accepted tree, commit as the leader, then run node "@VENDORS@/scripts/dev-copy.mjs" remove --copy "<copy>".

### developer
| Vendor | Role | State | Reason | Record | Command |
|---|---|---|---|---|---|
| antigravity | developer | available | | - | cd "<copy>" && env -u GIT_DIR -u GIT_WORK_TREE -u GIT_COMMON_DIR -u GIT_INDEX_FILE -u GIT_OBJECT_DIRECTORY -u GIT_ALTERNATE_OBJECT_DIRECTORIES -u GIT_CONFIG_GLOBAL -u GIT_CONFIG_SYSTEM -u GIT_CONFIG_PARAMETERS -u GIT_CONFIG_COUNT node "@WORK@/bin/fake-dev.mjs" --vendor antigravity --model gemini-4-neon-medium --effort high --prompt-file "<prompt file>" > "<scratch file>" 2> "<scratch file>.err" |
Recommend: antigravity
Steps:
1. When the work has a plan folder that Git tracks and that has uncommitted changes, commit those plan files, and only those, before anything else.
2. Make the remote-free copy: node "@VENDORS@/scripts/dev-copy.mjs" make --cwd "@WORK@/mathlib" --plan "<plan folder>". Keep copy, base, source, plan and gitConfig outside the copy.
3. Write the developer's brief into a new file outside the copy (<prompt file>).
4. Before each developer invocation, record the copy's pre-invocation tree ID (with git -C "<copy>" add -A && git -C "<copy>" write-tree on a temporary index, or compare dev-copy.mjs diff before and after).
5. Run the Command cell as it is with <prompt file> and a new <scratch file> outside the copy.
6. Verify the NDJSON stream in <scratch file> affirmatively: exit 0, complete parseable NDJSON lines, init.model matches requested model, init.permission_mode is "always-proceed", zero step_update events with state "ERROR" and a permission-denial error (permission check failed / Permission denied), explicit terminal result event with status "SUCCESS" (not ERROR or print_timeout), and a verified per-round diff showing the invocation changed files in the copy. Any violation fails the round with that reason; do not apply or commit.
7. Check the copy: node "@VENDORS@/scripts/dev-copy.mjs" check --copy "<copy>".
8. Export the diff: node "@VENDORS@/scripts/dev-copy.mjs" diff --copy "<copy>" --base <base> --out "<patch file>" --plan "<plan>".
9. Validate and review the pinned candidate inside the copy BEFORE calling dev-copy.mjs apply on "@WORK@/mathlib".
10. For a fix round: resume in the same copy adding -r <conversation id> before --prompt-file (at the fix round's effort). If resume fails, verify the copy tree is byte-identical to its pre-invocation tree before falling back to a fresh run; if the failed resume mutated any file in the copy, preserve the failed copy and restart from a clean copy seeded with the verified pre-invocation tree so failed-resume edits never leak into the patch.
11. Apply to the user's checkout ONLY after review accepts: node "@VENDORS@/scripts/dev-copy.mjs" apply --checkout "@WORK@/mathlib" --source <source> --patch "<patch file>". Verify the checkout matches the accepted tree, commit as the leader, then run node "@VENDORS@/scripts/dev-copy.mjs" remove --copy "<copy>".

### code review
Writers: antigravity
| Vendor | Role | State | Reason | Record | Command |
|---|---|---|---|---|---|
| codex | leader | available | | cross-vendor | |
| claude | reviewer | not available | not installed: the claude command-line tool; mstack-setup shows the command that installs it, for the user to run | - | |
Recommend: the leader's review
Steps:
1. Your own review as the leader is the review of this section, and it always runs. Hand it to mstack-receive-review with the lines Review: code review by the leader, Writers: antigravity and Reviewer vendor: codex.
