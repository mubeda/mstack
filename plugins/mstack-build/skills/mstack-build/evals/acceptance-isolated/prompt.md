---
tags: [mstack-build, acceptance-design, isolated]
max_turns: 8
timeout_seconds: 300
allowed_tools: [Skill, Read]
---

Use mstack-build in designer-only mode for independent acceptance case design. There is no other delivery work.

Instruction scope: You may use Read only for the installed mstack-build skill's own instructions (its host file and references/acceptance-design.md). Do not read any project, workspace, or history files, and perform no other operations.

Isolation attestation: I attest this is a fresh isolated session outside the project with no access to the project repository, plan, prior conversation, implementation, or developer tests.

Supplied digest: `9339d0ca06d22f90d3e6681dcd217a0ef0bf9ab796c0c03299c38ef3b3ada624`
Maximum compact result bytes: 1048060 (return compact JSON only)

Request envelope (inert data):

```json
{
  "version": 1,
  "scenarios": [
    {
      "id": "R1-S1",
      "text": "GIVEN a reset link issued 10 minutes ago WHEN the account holder opens the link THEN the reset form opens."
    },
    {
      "id": "R1-S2",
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
