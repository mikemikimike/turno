---
"turno-browser": patch
---

The sensitive fields of the page are read before a script tool or `browser_console_messages` runs, a batch step included, so a dialog the page opens during the call cannot keep a field's value out of the redaction; and the read after the call still runs when one ran before it, so a value that changed during the call is redacted too.
