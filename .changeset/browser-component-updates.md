---
"turno-browser": minor
---

`componentUpdates` in identity.json (format 15, `turno-browser set <id> --component-updates proxy|off`) says where Chrome's own component downloads go. A fresh profile pulled 21 MB of them in 90 seconds through a proxy. `"proxy"` (the default) sends them through the identity's proxy as before, and `"off"` starts Chrome with `--disable-component-update` (0.02 MB in the same 90 seconds). `turno-browser login` follows the same setting.
