---
"turno-browser": minor
---

`componentUpdates` in identity.json (format 15, `turno-browser set <id> --component-updates proxy|direct|off`) says where Chrome's own component downloads go. A fresh profile pulled 21 MB of them in 90 seconds through a proxy. `"proxy"` (the default) sends them through the identity's proxy as before, `"direct"` sends Chrome's update hosts around it, and `"off"` starts Chrome with `--disable-component-update`. `turno-browser login` follows the same setting.
