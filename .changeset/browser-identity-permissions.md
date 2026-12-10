---
"turno-browser": minor
---

`turno-browser set <id> --permissions notifications=deny,geolocation=grant` (identity.json `permissions`, format 15) settles what the identity's sites may use without asking: notifications, geolocation, clipboard, camera, microphone and MIDI, each `grant`, `deny` or `ask`, for every site. In a Chrome with a window a site's permission request waits for a person to answer Chrome's prompt; `deny` answers it at once. turno sets them through Chrome each time it opens the identity's Chrome and its `login` window, and `show` lists them.
