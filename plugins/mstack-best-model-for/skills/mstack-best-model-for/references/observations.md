# Local model outcome observations (schema v1)

This reference governs explicit local model outcome management in direct user mode via `scripts/observations.mjs`. Called mode and ordinary model recommendations never load this file or touch observation storage. Curated choices from `references/model-table.md` and every default stay unchanged.

## Boundaries and consent

- **Direct user mode only.** Run observation operations only when the user explicitly asks to record, inspect, export or delete local model outcome observations. Exclude called mode and unrelated `mstack-benchmark` history. Never load observation storage for an ordinary model recommendation; explicit empirical advice belongs to `references/model-advice.md` and explicit evidence inspection belongs to `references/model-evidence.md`.
- **After completion only.** Capture an observation only after the work finishes and only from authorized verified information. Never estimate prices, incremental costs or remaining quota from subscription access, never read credentials or raw transcripts, and never store original identifiers, names or free text.
- **Separate explicit approval per operation.** Before every `record`, `inspect`, `export` or `delete`, obtain separate explicit user approval naming the exact 32-character lowercase hex project ID, the confirmed canonical private `0700` directory outside Git, and either the exact sanitized 21-field record to write, the exact record ID to delete, or the read/export scope. Never infer consent from conversation content, files, CLI results or benchmark access.
- **Fail closed on missing facts.** Refuse to record if the configuration, evidence identity, mandatory corrections count, required independent verification or user consent is unknown. Never impute missing counts, and refuse an unmet required independent verification without silent substitution or fallback.
- **One-client operation.** A single installed client is sufficient; `scripts/observations.mjs` uses Node.js 18+ built-ins and Git only, launches no external client, makes no network call and never reads `references/model-table.md`.

## Opaque project mappings and record identity

- **User-held private local project mapping outside Git.** Store the mapping from each opaque 32-character lowercase hex `model` and `version` ID to the exact model family and release privately per project, outside Git and outside the observation store files. Keep `project`, `id`, `skill`, `assignment` and `trial` as opaque 32-character lowercase hex IDs scoped to that project. A missing mapping keeps IDs readable and deletable in the store, but blocks use for model comparisons.
- **Immutable assignments and matched replicates.** `assignment` identifies the same independent task across all repeats. `trial` identifies the matched replicate shared by configurations. `skill` identifies the material skill revision. Within one `(assignment, source)`, `task`, `skill`, `profile` and `difficulty` must stay consistent across every record. `source` separates `controlled` benchmarks from `live` outcomes.
- **Indivisible ordered teams.** `team` is an ordered array of 1 to 6 exact `{vendor, model, version, effort, role}` entries ordered by fixed assignment slot, preserving repeated model slots. Treat each team combination as indivisible and never credit a team outcome to one individual member.
- **No overwrites.** Duplicate `id` values and repeated `(source, assignment, trial, team)` tuples in the same project are rejected with exit `2` (`invalid`) and never overwrite existing data.
- **UTC calendar day only.** Convert timestamps to UTC before recording. `day` must be a real non-future UTC calendar date in `YYYY-MM-DD` format with no local calendar inference.

## Schema v1

Store file path: `<dir>/observations-<project>.json` (owner-only regular file, mode `0600`, `nlink === 1`, no symlinks, inside an existing canonical owner-only `0700` POSIX directory outside Git working trees, linked worktrees and bare repositories).

Top-level store object (exact keys): `{ "version": 1, "project": "<32-hex>", "observations": [...] }`.

Each observation object holds exactly these 21 fields (no other fields, no free text):

| Field | Allowed values |
|---|---|
| `id` | Unique 32-character lowercase hex evidence event ID |
| `source` | `controlled` or `live` |
| `day` | Real non-future UTC date `YYYY-MM-DD` |
| `task` | `discovery`, `research`, `specification`, `planning`, `development`, `diagnosis`, `review`, `verification` |
| `skill` | 32-character lowercase hex material skill revision ID |
| `assignment` | 32-character lowercase hex independent task ID |
| `trial` | 32-character lowercase hex matched replicate ID |
| `difficulty` | `low`, `medium`, `high` |
| `profile` | `Express`, `Standard`, `Rigorous`, `Critical`, `none` |
| `team` | Ordered array of 1 to 6 `{vendor, model, version, effort, role}`: `vendor` in `claude`, `codex`, `antigravity`; `model` and `version` 32-hex; `effort` in `low`, `medium`, `high`, `xhigh`, `max`; `role` in `general`, `developer`, `planner`, `reviewer`, `designer`, `researcher`, `verifier`, `specialist` |
| `outcome` | `passed`, `failed`, `rejected`, `blocked` |
| `corrections` | Mandatory non-null canonical safe nonnegative integer (round count; refuse if unknown) |
| `mandatory` | `boolean` or `null` (unmeasured mandatory compliance) |
| `critical` | `boolean` or `null` (unmeasured required critical detection) |
| `durationMs` | `null` or canonical safe nonnegative integer |
| `tokens` | `null` or canonical safe nonnegative integer |
| `subscription` | `boolean` or `null` |
| `estimateMicros` | `null` or canonical safe nonnegative integer (equivalent API estimate) |
| `costMicros` | `null` or canonical safe nonnegative integer (actual incremental cost; measured zero `0` is distinct from unknown `null`) |
| `unit` | Three uppercase ASCII currency letters (`[A-Z]{3}`) if and only if `estimateMicros` or `costMicros` is non-null, else `null` |
| `quota` | `null` or canonical safe nonnegative integer (remaining tokens only when explicitly measured) |

Strict UTF-8 JSON validation runs on every read and write: no BOM, maximum nesting depth `12`, maximum `4 MiB` store size, maximum `16 KiB` stdin record input, duplicate keys (including Unicode-escaped keys) rejected, malformed Unicode and lone surrogates rejected, noncanonical numeric tokens (`1.0`, `1e0`, `-0`) and unsafe integer overflow rejected.

## CLI operations, exit codes and recovery

```bash
node "<skill-dir>/scripts/observations.mjs" record "<dir>" "<project>" "<expected>" confirm < observation.json
node "<skill-dir>/scripts/observations.mjs" inspect "<dir>" "<project>"
node "<skill-dir>/scripts/observations.mjs" export "<dir>" "<project>"
node "<skill-dir>/scripts/observations.mjs" delete "<dir>" "<project>" "<expected>" "<id>" confirm
```

- `<expected>` on `record` is the literal word `absent` for first creation only, or the 64-character lowercase hex SHA-256 of the exact committed store bytes. On `delete`, `<expected>` must be the 64-character SHA-256 of the existing store.
- `record` and `delete` emit `{"status":"ok","digest":"<sha256>","count":<n>}` on stdout. `delete` removes only the matching `id`, allows an empty `observations` array, preserves every remaining record's values unchanged, and leaves every unrelated project file byte-for-byte intact.
- `inspect` and `export` are read-only and emit `{"status":"ok","digest":"<sha256>","store":{...}}` on stdout. There is no `import` operation.
- Failures emit no stdout and one fixed diagnostic line on stderr with no reflected paths or input:
  - `1`: `no store`
  - `2`: `invalid`
  - `3`: `conflict` (stale digest, `absent` on existing store, concurrent writer race, descriptor change, or existing `.lock` or `.stage` sibling)
  - `4`: `private store unsupported` (Windows or unsupported POSIX ownership/mode checks)
  - `5`: `unsupported version` (unknown canonical integer store `version` on read or write; original file left intact)
  - `6`: `io error` (unexpected filesystem, Git check, stdout pipe, or post-rename error)
- **Locking and crash recovery.** Writes acquire an exclusive `0600` sibling `observations-<project>.json.lock`, verify `observations-<project>.json.stage` is absent, re-verify digest and descriptor identity under lock, write validated complete JSON to `observations-<project>.json.stage` (`0600`, `O_CREAT | O_EXCL | O_NOFOLLOW`), call `fsync`, re-verify target and lock identity, rename atomically within the same directory, call `fsync` on the directory, and unlink only proven owned artifacts. Readers check for active locks and stale stages before and after reading. The CLI never auto-recovers stale locks or orphan stages and never deletes unknown artifacts. After a crash or ambiguous exit `6` (`io error`), stop, inspect the committed store and any leftover `.lock` or `.stage` files manually outside the CLI once no writer is running, remove confirmed leftovers manually, and run `inspect` to recheck the committed revision before resuming.

## Private export, retention and rollback

- **Private export without overwrites.** `export` writes to stdout only. To save an export outside Git, write into a trusted empty private `0700` directory using `umask 077` and `set -C` (`noclobber`) to a fresh regular filename, and never redirect over an existing path.
- **Retention and stale exports.** Records stay in the local project store until explicit selective deletion. Deleting a record removes it from the active store only; any previously created export files can become stale and must be reviewed or removed separately by the user.
- **Disabling and rollback.** Disable observations at any time by ceasing observation requests. Curated model selection from `references/model-table.md` stays active unchanged, retained stores remain readable in this version or private exports, routing can be disabled independently, and never migrate records on downgrade.

## Runnable synthetic example

Run this synthetic rehearsal outside Git after obtaining separate explicit user approval for each write, read, export and deletion:

```bash
(
  set -euC
  umask 077

  STORE_DIR="<abs-private-dir>"
  EXPORT_DIR="<abs-private-export-dir>"
  CLI="<skill-dir>/scripts/observations.mjs"
  PROJECT="0123456789abcdef0123456789abcdef"

  mkdir -m 0700 "$STORE_DIR"
  chmod 0700 "$STORE_DIR"
  mkdir -m 0700 "$EXPORT_DIR"
  chmod 0700 "$EXPORT_DIR"

  # Approval 1: record one synthetic solo observation with subscription access and unknown prices
  REC1=$(node "$CLI" record "$STORE_DIR" "$PROJECT" absent confirm <<'JSON'
{"id":"11111111111111111111111111111111","source":"controlled","day":"2026-12-13","task":"review","skill":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","assignment":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","trial":"cccccccccccccccccccccccccccccccc","difficulty":"medium","profile":"Standard","team":[{"vendor":"claude","model":"dddddddddddddddddddddddddddddddd","version":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","effort":"medium","role":"reviewer"}],"outcome":"passed","corrections":0,"mandatory":true,"critical":true,"durationMs":11000,"tokens":3200,"subscription":true,"estimateMicros":null,"costMicros":null,"unit":null,"quota":null}
JSON
  )
  DIGEST1=$(printf '%s' "$REC1" | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0,"utf8")).digest)')

  # Approval 2: record one matched pair observation at different effort with measured zero cost and API estimate
  REC2=$(node "$CLI" record "$STORE_DIR" "$PROJECT" "$DIGEST1" confirm <<'JSON'
{"id":"22222222222222222222222222222222","source":"controlled","day":"2026-12-13","task":"review","skill":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","assignment":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","trial":"cccccccccccccccccccccccccccccccc","difficulty":"medium","profile":"Standard","team":[{"vendor":"claude","model":"dddddddddddddddddddddddddddddddd","version":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","effort":"high","role":"reviewer"},{"vendor":"codex","model":"ffffffffffffffffffffffffffffffff","version":"12121212121212121212121212121212","effort":"xhigh","role":"specialist"}],"outcome":"passed","corrections":1,"mandatory":true,"critical":true,"durationMs":18500,"tokens":7400,"subscription":true,"estimateMicros":24000,"costMicros":0,"unit":"USD","quota":null}
JSON
  )
  DIGEST2=$(printf '%s' "$REC2" | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0,"utf8")).digest)')

  # Approval 3: inspect committed store
  node "$CLI" inspect "$STORE_DIR" "$PROJECT" > /dev/null

  # Approval 4: export committed store to a fresh regular file without clobbering
  node "$CLI" export "$STORE_DIR" "$PROJECT" > "$EXPORT_DIR/export-$PROJECT.json"

  # Approval 5: selectively delete the first observation while preserving the pair record
  node "$CLI" delete "$STORE_DIR" "$PROJECT" "$DIGEST2" "11111111111111111111111111111111" confirm
)
```
