---
"turno-browser": minor
---

Each line of `browser_cookie_list` now ends with when its cookie expires (`expires: <UTC time>`) or `session` for a cookie Chrome drops when it closes, so an agent can tell whether a sign-in will outlive a restart of the browser.
