---
"turno-browser": patch
---

A page with a cross-site iframe whose script never yields (a busy loop in an ad or a widget) no longer hangs the browser tools. Chrome runs such an iframe in its own process, so the page around it keeps working, but the frame never answers a script: `browser_snapshot`, a click or `browser_evaluate` after loading the page used to wait for it, the snapshot for Playwright's 30 seconds and the read of the page's password fields for good. Before reading the page, turno now asks each child frame for a trivial script (in an isolated world the page cannot see); one that has not answered within a second is left out of the snapshot, the field read and the wait after an action, and the result names it under `### Frames`.
