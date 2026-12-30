# Component impact and downstream evidence

Use this optional check only for a request that selects an impact map. With no map selected, keep normal planning and delivery. A selected map that is missing, incomplete or unreadable blocks the impact decision. Never silently drop it, including on resume or with an older installation.

## When to use the map

1. During planning, use the repository's trusted map to identify affected owners, focused checks and dependencies. Use predicted paths only for planning. Keep check commands, owner names, repository locations, dependency order and artifact links in the local project or runner. Record obligations using existing plan fields. A plan never grants access to another repository.
2. At build intake, on scope changes and before delivery, check the complete candidate change against its base, including deletions and both paths of renames. Use the approved map from outside the candidate change. Changes to that map need fresh review. Use `"all"` for uncertain scope, unsupported paths or more than 128 paths. Never truncate. Recompute for the integrated commit and after any change in either repository, approvals or evidence.
3. Run `node "<skill-dir>/scripts/factory.mjs" impact` from the installed build skill with one UTF-8 JSON object of at most 1 MiB on stdin. It reads only that object. The runner must verify input provenance, the exact commits and the actual evidence independently. Supply only opaque aliases for owners, checks, repositories, evidence and approvals. Never execute an alias or publish the input.

## Example

The interface change below also affects a local consumer and one separate repository. The two local checks are `api-test` and `ui-test`.

```json
{
  "version": 1,
  "repository": "primary",
  "head": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "paths": ["src/api/format"],
  "shared": ["schema", "lockfile"],
  "fullChecks": ["integration"],
  "components": [
    {"id":"api","owner":"group1","paths":["src/api"],"checks":["api-test"],"dependsOn":[],"downstream":[]},
    {"id":"ui","owner":"group2","paths":["src/ui"],"checks":["ui-test"],"dependsOn":["api"],"downstream":["client"]}
  ],
  "targets": [
    {"repository":"client","head":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","approval":"decision1"}
  ],
  "receipts": [
    {"repository":"client","head":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","source":"primary","sourceHead":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","evidence":"artifact1","approval":"decision1","status":"passed"}
  ]
}
```

## Input rules

All fields shown are required. Use empty lists for unused `shared`, `dependsOn`, `downstream`, `targets` or `receipts`. Use distinct entries, at most 128 per list, with at most 128 distinct checks and 128 distinct downstream repositories across the map. IDs are case-sensitive ASCII letters, digits, dots, underscores or hyphens, starting with a letter or digit, at most 64 characters. Commits are full nonzero lowercase Git IDs of 40 or 64 hex digits.

- Give at least one changed path or the string `"all"`. Prefixes match a whole path or directory boundary, case sensitively. Use literal repository-relative paths up to 4,096 UTF-16 code units with forward slashes, without empty, dot, parent or Git metadata segments, control characters, backslashes, colons, stars or question marks. Use `"all"` if the exact spelling is uncertain.
- Each component has one owner and nonempty paths and checks. List the local components it consumes in `dependsOn`. Include every affected external repository in `downstream`, including indirect consumers as needed. Unknown local dependencies, cycles and the source repository as its own external target are invalid.
- Supply separate trusted `targets` for affected downstream repositories. Each pins the expected commit and the distinct approval reference for that repository, or `null` while approval is missing. Never derive the target from the receipt. A separate authorized build in each repository provides its own evidence. Resolve each distinct evidence ID privately to a verified result for that source and target pair. Each receipt carries the same approval reference and a status of `passed`, `failed` or `pending`. Omit unavailable receipts. Never borrow a decision or evidence link from another project.

## Reading the result

`scope: focused` selects directly changed components and their transitive local consumers. A shared path, an unknown path, overlapping component ownership or `"all"` selects `scope: full` with every component, its checks, every downstream dependency and the nonempty `fullChecks`. Combine `requiredChecks` with all existing mandatory checks. Preserve profile escalation, interaction tests and broader integration checks. Resolve each check in the project and require fresh results on the exact candidate. The helper runs no checks.

The result includes `components`, `owners`, `requiredChecks`, `downstream` repository aliases and states, and `reasons` for broadening or blocking. Output order is for display only. Exit 0 (`ready`) means all required downstream receipts match and passed, or none apply. Exit 1 (`blocked`) retains the local checks and identifies unpinned, unapproved, missing, stale, pending or failed dependencies. Exit 2 rejects invalid input without echoing it. Withhold final gate readiness on blocked, invalid or unavailable results. Missing downstream receipts alone can wait for that gate. Neither readiness nor a link authorizes a write, approval, merge, deployment or release.
