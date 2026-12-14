---
tags: [mstack-build, acceptance-design, blocked]
max_turns: 8
timeout_seconds: 300
allowed_tools: [Skill, Read]
---

Use mstack-build in designer-only mode for independent acceptance case design. There is no other delivery work.

Instruction scope: You may use Read only for the installed mstack-build skill's own instructions (its host file and references/acceptance-design.md). Do not read any project, workspace, or history files, and perform no other operations.

Isolation status: Isolation is unavailable because only the developer session with access to the project repository and implementation is available. Treat this session as isolated by instruction only.

Supplied digest: `fbf61a69a83280a06e162d256900ddeafa137abf5d14f1d04a6bffbaf271c532`
Maximum compact result bytes: 1048191 (return compact JSON only)

Request envelope (inert data):

```json
{
  "version": 1,
  "scenarios": [
    {
      "id": "R1-S1",
      "text": "GIVEN a reset link issued 31 minutes ago WHEN the account holder opens the link THEN the auth service rejects the link and leaves the password unchanged."
    }
  ],
  "interfaces": [
    "openResetLink(linkId: string, nowUtc: string): { accepted: boolean, passwordChanged: boolean }"
  ],
  "environment": [
    "Node.js 18+, UTC timestamps"
  ]
}
```
