---
"turno-browser": minor
"turno-cli": patch
---

`browser_evaluate_page` runs a function in the page's own context, where the page's globals and functions are (a value kept in a variable, jQuery, an ASP.NET `__doPostBack`); `browser_evaluate` runs isolated and reads them as `undefined`. It is listed only with `TURNO_BROWSER_PAGE_SCRIPTS=on` in the server's environment, is refused on a page `browser_login` filled, and its result is redacted like every other, with the cookies and web storage read again after the call. An identity policy that lists `evaluate` turns it off. `turno help environment` lists the setting.

`browser_evaluate` and `browser_evaluate_page` are also refused on any tab with a frame of the same security origin as one of the frames of a page `browser_login` filled, while that fill stands: a script there could reach the filled frame through `window.opener` or a named window. The origin is the document's own, so an about:blank popup counts with its opener's. An in-page anchor or a history API navigation no longer releases a filled page: only another document does. A filled document that goes into the back/forward cache empties the fields that were filled first (whatever their type by then, in a shadow root or in no form; a checkbox or a radio keeps its value), and going back to it (`browser_navigate_back`) holds the page again. When an origin cannot be read the call is refused with a message that says so.
