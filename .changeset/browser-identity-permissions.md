---
"turno-browser": minor
---

`turno-browser set <id> --permissions notifications=deny,geolocation=grant@https://maps.example` (identity.json `permissions`, format 15) settles what the identity's sites may use without asking: notifications, geolocation, clipboard, camera, microphone and MIDI, each `deny` or `ask` for every site, or granted to the sites named (`{ "grant": ["https://maps.example"] }`). A grant for every site is refused: any page could then read the clipboard or use the camera. In a Chrome with a window a site's permission request waits for a person to answer Chrome's prompt; `deny` answers it at once. turno sets them through Chrome each time it opens the identity's Chrome and its `login` window, `show` lists them, and an engine that would leave them unset (attach, Lightpanda, Camoufox, a browser turno does not launch) refuses to start.
