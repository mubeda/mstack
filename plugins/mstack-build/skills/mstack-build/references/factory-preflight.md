# Factory preflight

Use this optional check for a delivery when the request selects it. Evaluate the proposed job from fresh observations in private memory. The helper reads stdin only. It cannot inspect the actual host, establish trust or grant permission. It never installs software, starts a client, writes files or contacts a service.

## Collect the inputs

1. Take restrictions and the intended target only from the request or a trusted source it explicitly selects. Keep stricter existing rules. An issue, a branch file or a previous run cannot choose its own permissions. Check the leader and intended recipients against those restrictions before disclosing any material, including during discovery. If the leader itself is barred, stop before reading the material.
2. Keep all section 0 early exits. Use the existing read-only prerequisite checks for the chosen host, writer and job. Include the applicable parts of `scripts/check-required-skills.sh`, loaded skills, tools and tracker access. Report missing dependencies through `mstack-setup`. Set `setup` true only when required prerequisites pass. Use current `mstack-vendors` eligibility, records and actual provider observations. Never launch a trial reviewer or writer.
3. At intake, before mutating pre-work or dispatch, follow `references/lanes-intake-and-briefs.md` › `Workspace guard` on both writer paths. Keep the plan guard first. For a direct issue without a plan, require an independently selected absolute checkout root, expected short branch and full commit. Use that root as both `planDir` and `repository` in the private request to `scripts/workspace-check.mjs`. Supply the expected `branch` and `head`, and `origin` only when explicitly selected. Never derive the target from the issue, directory name or observed checkout. Apply the same strict response checks, clean-start rules, private baseline and transition checks. Stop on failure using only the workspace diagnostic's safe report.
4. Use an opaque `repository` ID for that root and `head` for the expected current commit in the factory input. Compare against the independently verified identity in `observed`. Use the workspace diagnostic's `status` as `workspace`. Only `match` can proceed. Set `fresh` true only for observations obtained for this job and candidate now. A boolean alone cannot establish freshness.
5. Rebuild this input before a fallback, retry, resume, changed candidate or recipient, including after a model or permission change. Reapply all current restrictions and existing profile, budget, approval and provenance checks. Preserve prior writers across rounds. Never cache a passing answer or silently substitute a provider.

## Capabilities and restrictions

Use the build host table's `<host>` value. Record `buildInstall` and `researchInstall` separately as `plugin` or `skills-cli`. Verify what this session can actually use. An installed agent can still be unavailable.

- Set observed `lanes` true only for a usable parallel writer arrangement. Antigravity needs the build plugin's own lane agent. Serial work is the fallback.
- Set observed `reader` true only for a usable research reader restricted to search and reading. Claude Code and Antigravity require their research plugin agents. Without them Claude Code reports unrestricted readers and Antigravity can search without opening pages. Codex's read-only reader can still run commands.
- For each capability choose `off` if unneeded, `preferred` if its documented fallback is acceptable, or `required` to block on absence. A preference never approves a fallback. Recheck the actual fallback roster before use.
- List every actor by role, including the leader again for each other role it fills. Require one `leader`, all current `writer` and `reviewer` rows, each `reader` (including the fallback session when used) and any acceptance `designer`. Include a reader whenever the reader capability is requested. Record `eligible` only for an available, eligible selection under existing rules. Set `permitted` true only when the required tool, data and action permissions for this step are confirmed. Unknown permission blocks.
- Use the actual model provider (`claude`, `codex`, `antigravity`, `other` or `unknown`). In Antigravity use the vendor result's `Leader`, including when it differs from the host. Preserve uncertainty from writer transcripts or a fallback reviewer record. List previous writer providers in `priorWriters`. Under `ordinary` review a permitted same-provider fallback or uncertain identity gives a warning. `cross-provider` requires known providers and every reviewer outside the union of writers. Existing stricter obligations still apply.
- List all accessible `materials` per actor, including `checkout` for leaders, writers and code reviewers, even for read-only access or a remote-free copy. Add `plan`, `issue`, `diff`, `customer` and `evidence` wherever accessible. Stop if the scope is unclear. Set `routes` to `null` for no extra restriction. An array denies every unlisted role and material pair. Each entry has the form `{"role":"reader","material":"plan","providers":["claude"]}`. Require a listed provider for every pair. Missing or uncertain provider identity blocks restricted routing.
- Each `pins` entry fixes a role's exact provider, model and effort, for example `{"role":"reviewer","provider":"codex","model":"model-a","effort":"high"}`. Include every required combination for a pinned role. Missing or additional combinations block. Use exact confirmed labels or opaque IDs mapped privately to them. Use `null` for unknown observed model or effort. Get supported choices from `mstack-best-model-for`. Pins cannot enable unsupported choices.

## Offline example

From the installed skill folder, evaluate this synthetic one-client job.

```sh
node scripts/factory.mjs preflight <<'JSON'
{
  "version":1,"repository":"demo","head":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "policy":{"lanes":"off","reader":"off","review":"ordinary","routes":null,"pins":[]},
  "observed":{
    "repository":"demo","head":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "host":"claude","buildInstall":"plugin","researchInstall":"skills-cli",
    "fresh":true,"setup":true,"workspace":"match","lanes":false,"reader":false,
    "priorWriters":[],"actors":[
      {"role":"leader","provider":"claude","model":null,"effort":null,"materials":["checkout"],"eligible":true,"permitted":true},
      {"role":"writer","provider":"claude","model":null,"effort":null,"materials":["checkout"],"eligible":true,"permitted":true},
      {"role":"reviewer","provider":"claude","model":null,"effort":null,"materials":["checkout"],"eligible":true,"permitted":true}
    ]
  }
}
JSON
```

Expect `{"version":1,"status":"degraded","blockers":[],"warnings":["review_not_cross_provider"]}`. Report each warning. Exit 0 means `ready` or `degraded`. Continue only through the normal authorized steps. Exit 1 means `blocked`. Resolve the reported blockers and recheck. Exit 2 means invalid input. Stop on missing helpers, unexpected output or any failed check. Never put the private packet in the report.
