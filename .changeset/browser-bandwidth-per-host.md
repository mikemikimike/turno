---
"turno-browser": minor
---

`turno-browser bandwidth <id> [--since 30m|24h|7d] [--json]` reports the bytes an identity's browser moved per host over a window: requests, received (headers plus the compressed body, as they came over the connection) and sent, the busiest host first. The server writes the counts to `bandwidth.jsonl` in the identity's state folder; responses from Chrome's cache or the resource cache are not counted, downloads count their file and WebSockets their frame payloads, and the `login` window is counted too. A request cut before it finished is not seen, so a counting proxy reads more where large transfers are cut off.
