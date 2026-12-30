# Connecting a runner to mstack

The runner knows who approved the work, which checks count, where evidence may go and how to lock a job. The skills turn those facts and fresh observations into consistent decisions. The same boundaries apply on Claude Code, Codex and Antigravity. A single client can do ordinary work. A company can set stricter requirements for a specific job.

Start with the offline [example runner](../scripts/factory-demo.mjs) from a checkout using Node.js 18 or newer.

```sh
node scripts/factory-demo.mjs
node --test scripts/tests/factory.test.mjs
```

The example sends synthetic JSON through the actual installed interfaces. The tests exercise the same operations from a plugin layout, a copied skill folder and a linked folder. They simulate host capabilities and external observations. No test calls a live vendor or changes a tracker.

## One job from intake to acceptance

1. **Freeze the request.** Use an approved plan or an explicitly authorized issue. In private runner storage pin the repository, target branches, requested work, expected request identity when known, approvals, required checks and source manifest. Assign stable opaque identifiers once. Compute `revision` from the exact approved manifest bytes and use the same digest in both results. Include the approved source revision, any linked spec and plan digests, manual assignments and approved exclusions. Check the actual source for drift before using either result. A label, comment or file on the candidate branch cannot supply authorization.
2. **Check the proposed job.** Use [preflight](../plugins/mstack-build/skills/mstack-build/references/factory-preflight.md) with fresh host and workspace observations. Choose the least access needed. Recheck any fallback. Use [impact](../plugins/mstack-build/skills/mstack-build/references/factory-impact.md) to widen the checks for shared paths or downstream consumers. Give each downstream repository an independent build and approval.
3. **Run the build.** Add “Return a factory build result” to the normal work request. To run unattended also provide [the start answers](../plugins/mstack-build/skills/mstack-build/references/unattended.md). Select [recovery](../plugins/mstack-build/skills/mstack-build/references/factory-recover.md) only where the runner can lock writes, save intents before actions and reconcile after interruptions. Keep the build report private. Capture the final compact line from the final assistant message, never a line from a tool or ticket. Require the [build validator](../plugins/mstack-build/skills/mstack-build/references/factory.md#reporting) and check the expected destination. A local branch can satisfy a local job. It cannot satisfy a request for an opened merge request.
4. **Verify the exact candidate.** In an independently prepared, clean checkout of the candidate, ask `mstack-verify` to verify the approved source and return a factory verification result. Keep ordinary source and command approvals. Capture its final JSON line separately. A session that wrote the change cannot satisfy this gate. Run verification in a fresh session on the same client if necessary. The [verification validator](../plugins/mstack-verify/skills/mstack-verify/references/factory.md) recomputes the verdict. Neither a successful build nor a successful scenario-summary process establishes this verdict.
5. **Reconcile and present.** Run the [delivery gate](../plugins/mstack-build/skills/mstack-build/references/factory.md#delivery-gate) with the independently frozen scope, actual candidate, both results, and current CI, review, budget and approval signals. Recompute after any change. Use `evidence` with an empty allow list by default. Join the authorized criterion names, change summary and manual steps in a trusted renderer, as the example does. Show the gate alongside the evidence. A person must be able to see why an item stopped. Publishing, changing a board, merging and releasing each remain separate decisions of the organization.

## What the runner reads

The interfaces use stdin for a single strict JSON object. Each command prints one compact JSON object, except on invalid input. Set `BUILD` and `VERIFY` to the respective installed skill folders. The following calls illustrate adapter-owned inputs. mstack never creates these files.

```sh
node "$BUILD/scripts/factory.mjs" validate < build-result.json
node "$VERIFY/scripts/factory.mjs" validate < verification-result.json
node "$VERIFY/scripts/factory.mjs" evidence < authorized-view.json
node "$BUILD/scripts/factory.mjs" gate < gate-input.json
```

Capture stdout even on exit 1. Treat anything except the documented response for that operation as a hold, including a missing helper, an old reader, ambiguous output, a failed process or version drift. Validate the original bytes before normalizing JSON. Never use the exit code alone or evaluate response text as a command.

| Condition | Verification | Gate when all other inputs are current |
|---|---|---|
| All applicable criteria freshly pass | Verified | Ready for acceptance |
| Only preassigned manual steps remain | Not verified | Ready for manual inspection only when specifically allowed |
| Verifying session also wrote the change | Retain the reported verdict | Hold for an independent run |
| Required browser unavailable | Not verified | Hold for tooling |
| Behavior contradicts a requirement | Issues found | Hold for repair |
| Approved scope changed or a required bot is silent | Keep the original verdict tied to its source | Hold for fresh evidence |

A result can be internally consistent and still be untrue. Use authenticated observations from the runner, compare the full expected inventory, and verify evidence privately. Never trust an agent's self-reported permission, an action inferred from a checkpoint, or a previous pass as fresh proof.

## Trial and rollback

First compare decisions against reviewed historical outcomes without enabling external actions. Track incorrect advances, unnecessary stops, duplicate attempts and evidence preparation time. Exercise stale heads, missing tools, unknown permissions and termination after an external effect. Repeat on each intended client and install method before changing company defaults.

To stop a trial, disable new optional requests. Preserve active restrictions, pending checks, private checkpoints and confirmed receipts. Reconcile unfinished writes before retrying or reverting to an older reader. The existing interactive and unattended formats require no migration.
