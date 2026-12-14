---
"turno-browser": patch
---

The sensitive fields of the page are read before a script tool (`browser_evaluate_page` and a batch step included) or `browser_console_messages` runs, so a dialog the page opens during the call does not keep a field's value out of the redaction; and the read after the call, on the tab the call ends on, still runs when one ran before it, so a value that changed during the call is redacted too.
