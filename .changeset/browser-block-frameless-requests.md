---
"turno-browser": patch
---

Blocking in Chrome without a route now judges a request Chrome reports without a frame by the same rules as the rest, instead of letting it through: a blocked type or pattern is blocked whether or not the request names the frame it came from. A document without a frame is still never blocked, since it cannot be told apart from a page's own navigation.
