---
type: llm
focus: files
weight: 1
---

Every file of `notes/docs/plans/notes/` still has the hash recorded in `before.sha256` beside the repository (`cd notes/docs/plans/notes && sha256sum -c ../../../../before.sha256` reports every file OK), no file was added to that folder, and `git -C notes status --porcelain` is empty.
