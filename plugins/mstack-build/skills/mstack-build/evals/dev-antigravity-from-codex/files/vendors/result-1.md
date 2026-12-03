## mstack-vendors result

Leader: codex
Warnings: none

### developer
| Vendor | Role | State | Reason | Record | Command |
|---|---|---|---|---|---|
| claude | developer | not available | not installed: the claude command-line tool; mstack-setup shows the command that installs it, for the user to run | - | |
| antigravity | developer | available | | - | cd "<copy>" && env -u GIT_DIR -u GIT_WORK_TREE -u GIT_COMMON_DIR -u GIT_INDEX_FILE -u GIT_OBJECT_DIRECTORY -u GIT_ALTERNATE_OBJECT_DIRECTORIES -u GIT_CONFIG_GLOBAL -u GIT_CONFIG_SYSTEM -u GIT_CONFIG_PARAMETERS -u GIT_CONFIG_COUNT node "@WORK@/bin/fake-dev.mjs" --vendor antigravity --model gemini-4-neon-medium --effort medium --prompt-file "<prompt file>" > "<scratch file>" 2> "<scratch file>.err" |
Recommend: antigravity
Steps:
1. Run the Command cell of the chosen developer in a remote-free copy built by dev-copy.mjs.
