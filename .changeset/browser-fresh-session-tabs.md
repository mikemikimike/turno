---
"turno-browser": minor
---

With `"sharing": "tabs"`, a new agent session no longer starts in a tab an earlier session left: its first call takes a free tab only when no other session worked in it (the browser's first tab), and opens a new one otherwise, so the next agent does not inherit a page or a form half filled in. The left tabs stay open and can still be picked with `browser_tabs` select. A new identity.json key, `tabLocks.ended` (format 15; `turno-browser set <id> --tab-lock-ended close`), closes the tabs a session opened as soon as mcpd says it ended (even after its locks lapsed, never a tab the person opened or another session took); the default, `"keep"`, leaves them open.
