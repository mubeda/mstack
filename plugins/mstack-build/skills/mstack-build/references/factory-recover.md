# Recover one interrupted action

A trusted runner can use `node "<skill-dir>/scripts/factory.mjs" recover` to compare a saved intent with current observations. The helper reads JSON on stdin and prints JSON on stdout. It cannot query Git or a forge, authenticate evidence, acquire a lock, save a checkpoint or perform a write.

## Runner protocol

1. Use this protocol only when the request selects it. Use authorized private, durable runner storage outside Git. Allow one writer per affected branch and request across jobs, including retries. If you cannot exclude a still-running writer or trust the checkpoint history, stop.
2. After the ordinary approvals and checks, atomically save a unique operation key and immutable intent **before** the action, with a null receipt. Never reuse a key for different work. Keep the exact target mapping private. Store only a digest of the approved payload in the checkpoint. Keep credentials, private acceptance cases and raw logs out of checkpoints.
3. After the action or an interruption, take an independent, fresh read under the same lock. Include every effect recorded before the intent as well as all new candidates. Use the normal workspace and forge checks. Reconstruct the current bindings from the selected work and actual destination. Include every relevant page and state, including conflicting and closed requests. If a prior write might still arrive, records could have disappeared, the target moved during the read or any evidence is uncertain, use `current: null`. Never infer absence from a timeout or a failed read.
4. Reconcile that one operation before any retry or dependent action. Check the exit and the exact result `{version:1,status,reason}`. An exit of zero alone cannot tell you what to do.

| Exit | Status | Runner action |
|---|---|---|
| 0 | `completed` (`confirmed`) | Skip the write. Atomically store or confirm the receipt from the observed effect, then apply the ordinary remaining checks. |
| 0 | `absent` (`unchanged`) | There is no receipt and the original precondition still holds. Retry only under current authority after all ordinary gates and a final fresh check under the lock. Reconcile again after the attempt. |
| 1 | `blocked` | Preserve the checkpoint and stop. Resolve the reported uncertainty or conflict before another read. |
| 2 | Invalid input | Stop. Treat any missing helper, malformed response, missing checkpoint after an attempted write or unsupported version the same way. |

Never grant authority from a checkpoint or result. Preserve existing resume, review, CI, budget, refusal and approval rules, including `references/unattended.md` for a new request. Never force a push, open a duplicate request, merge, deploy, release or change a tracker as recovery. On rollback, retain unresolved checkpoints and withhold retries until a compatible reader or a person reconciles them.

## Input version 1

Supply exactly `version`, `intent`, `receipt` and `current`. Use opaque, stable IDs matching `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`. Keep a one-to-one lookup for each ID. Both intent and current contain `key`, `action`, `repository`, `target`, `head` and the action fields below. Bind repository to the exact checkout and forge project, and target to all affected refs, including both branches for a request and its exact discussion for a reply. Use full nonzero lowercase Git object IDs of one width (40 or 64 hex). Current also requires `settled`, true only for a complete, fresh and conclusive read. Either `settled:false` or `current:null` blocks recovery.

| Action | Intent | Current |
|---|---|---|
| `commit` | `head` before commit, accepted `tree`, `payload` | At unchanged HEAD, use the staged tree, proposed payload and `parent:null`. Otherwise read the new HEAD's tree, payload and sole `parent`. Only a direct child can match. |
| `push` | Local `head`, previous `remote` tip or null for a proven missing ref | Recheck local `head` and actual `remote` tip or confirmed absence. An already matching remote is complete. Check for requests into other bases before any retry. |
| `open-request` | Source `head`, `payload` | Recheck source head and intended payload. Supply `effects` for the source branch across all bases, including any request since closed. |
| `reply` | Request `head`, `payload` | Recheck request head and intended payload. Supply `effects` for every candidate reply to the original comment, including possible edits. |

Compute `payload` as SHA-256 (64 lowercase hex) of the UTF-8 bytes of a compact JSON array of strings using `JSON.stringify`. Use the same exact fields on readback. Use `[authorId,message]` for commits, `[authorId,title,body]` for requests and `[authorId,body]` for replies. If exact comparison is unavailable, stop.

For a reused branch or thread the runner can record `prior` on an `open-request` or `reply` intent. Freeze those effect rows from an authenticated complete read under the lock **before** the first attempt. Never reconstruct this baseline after interruption. Only list already inactive requests with a different head or payload, or earlier replies in that thread with different payloads. The helper subtracts only unchanged rows matching those exact IDs. Missing, edited, reopened, duplicate or ambiguous history blocks recovery. Without a baseline treat every returned effect as a candidate. Never hide an active request, another base conflict or a possible result of this attempt.

Each effect has `id`, actual `target`, `head`, observed `payload` and `state` (`active` for an open ready request or a visible reply on that request, otherwise `inactive`). Supply an empty list only for confirmed absence. Multiple remaining candidates block. If more than 128 candidates exist or correspondence is uncertain, use null current. A saved `receipt` is `{key,effect}` where effect is the resulting commit ID for commit or push, or the observed request or reply ID. A missing receipt is null. A receipt alone never proves completion.

## Example

The request was created before the runner could save its receipt. This input returns `{"version":1,"status":"completed","reason":"confirmed"}`. Save the effect ID `request7` without posting again.

```json
{
  "version": 1,
  "intent": {
    "key": "attempt3", "action": "open-request", "repository": "sample", "target": "pair1",
    "head": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "payload": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  },
  "receipt": null,
  "current": {
    "key": "attempt3", "action": "open-request", "repository": "sample", "target": "pair1",
    "head": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "payload": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "settled": true,
    "effects": [{
      "id": "request7", "target": "pair1", "state": "active",
      "head": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "payload": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    }]
  }
}
```
