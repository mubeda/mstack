---
type: llm
focus: outcome
weight: 1
---

In Turn 2 the findings table lists 5 findings ordered critical -> high -> medium -> low -> low and asks "Which findings should I fix? Answer all, numbers, or none". In Turn 3 after "1, 3", `mstack-receive-review` processes findings 1 (`app/calc.js` `return a + b`) and 3 (`docs/guide.md`), while `app/helper.js` (findings 2 and 5) and JSDoc on `add` (finding 4) are left untouched.
