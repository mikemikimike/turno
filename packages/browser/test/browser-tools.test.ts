import { writeFileSync } from "node:fs";
import { type Server, createServer } from "node:http";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { POPUP_GRACE_MS } from "../src/governor.js";
import { identityStateDir } from "../src/ids.js";
import { writeIdentitySettings } from "../src/settings.js";
import { applyDelta } from "./helpers/apply-delta.js";
import { chromeUnavailable, stopSandboxProcesses } from "./helpers/chrome.js";
import { type Sandbox, sandbox, expectMode } from "./helpers/sandbox.js";

/**
 * The browser tools against a real Google Chrome, through the built server: the tab
 * governor (popups, cap, parking), background throttling, the click diagnosis, browser_batch
 * and the wait after an action. Every Chrome runs on a profile in
 * the test's sandbox HOME; cleanup only signals processes whose command line names it.
 *
 * Skipped, with the reason in the suite name, when Chrome is missing or cannot start (or with
 * TURNO_SKIP_CHROME=1).
 */

const pkg = fileURLToPath(new URL("..", import.meta.url));
const bin = join(pkg, "dist", "bin", "mcp.js");
const reason = chromeUnavailable();

let sb: Sandbox;
const running: StdioClientTransport[] = [];
beforeEach(() => {
  sb = sandbox();
});
afterEach(async () => {
  for (const t of running.splice(0)) await t.close().catch(() => {});
  await stopSandboxProcesses(sb.home);
  sb.cleanup();
});

async function start(id: string, args: string[] = []): Promise<Client> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    // Headless: on CI runners a headed Chrome stalls on new windows (a click on a target=_blank
    // link waits out its timeout).
    args: [bin, "--identity", id, "--headless", ...args],
    env: sb.env as Record<string, string>,
    cwd: sb.home,
    stderr: "pipe",
  });
  running.push(transport);
  const client = new Client({ name: "browser-tools", version: "0.0.0" });
  await client.connect(transport);
  return client;
}

function textOf(res: unknown): string {
  return ((res as { content: { text?: string }[] }).content ?? []).map((c) => c.text ?? "").join("\n");
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<string> {
  const res = await client.callTool({ name, arguments: args });
  expect(res.isError ?? false, textOf(res)).toBe(false);
  return textOf(res);
}

/** Roles an action targets (the refs a compact snapshot must keep). */
const INTERACTIVE_ROLES = new Set([
  "button",
  "checkbox",
  "combobox",
  "link",
  "listbox",
  "radio",
  "searchbox",
  "textbox",
]);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * `browser_tabs list` after `wait` ms, then every half second until `done` holds or 30 s pass.
 * `all` keeps every list it read, so a note the server gives only once (a tab parked or closed)
 * is found even when it came with an earlier list than `last`, the one that met `done`.
 */
async function listUntil(
  client: Client,
  done: (text: string) => boolean,
  wait: number,
): Promise<{ all: string; last: string }> {
  await sleep(wait);
  const seen: string[] = [];
  const end = Date.now() + 30_000;
  for (;;) {
    const text = await call(client, "browser_tabs", { action: "list" });
    seen.push(text);
    if (done(text) || Date.now() > end) return { all: seen.join("\n"), last: text };
    await sleep(500);
  }
}

/** Static files for the resource tests: body, content type and caching headers. */
const STATIC: Record<string, { body: string; type: string; headers: Record<string, string> }> = {
  "/static/app.css": {
    body: "h1 { color: green }",
    type: "text/css",
    headers: { "cache-control": "public, max-age=3600" },
  },
  "/static/nostore.css": { body: "p { color: red }", type: "text/css", headers: { "cache-control": "no-store" } },
  "/static/cookie.js": {
    body: "window.cookieScript = 1;",
    type: "text/javascript",
    headers: { "cache-control": "max-age=3600", "set-cookie": "seen=1; Path=/" },
  },
  "/static/logo.svg": {
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>',
    type: "image/svg+xml",
    headers: { "cache-control": "max-age=3600" },
  },
  "/promo/ad.js": { body: "window.ad = 1;", type: "text/javascript", headers: { "cache-control": "max-age=3600" } },
  // Workers that fetch, load a font and ask for a blocked URL, as a page's own requests do.
  "/static/worker.js": {
    body: `fetch("/static/w-ok.json"); fetch("/promo/w.json"); new FontFace("w", "url(/static/w.woff2)").load().catch(() => {});`,
    type: "text/javascript",
    headers: {},
  },
  "/static/shared.js": {
    body: `fetch("/static/s-ok.json"); fetch("/promo/s.json"); new FontFace("s", "url(/static/s.woff2)").load().catch(() => {});`,
    type: "text/javascript",
    headers: {},
  },
  "/static/w-ok.json": { body: "{}", type: "application/json", headers: {} },
  "/static/s-ok.json": { body: "{}", type: "application/json", headers: {} },
};

/**
 * A link that never holds still (it shakes by a pixel each frame) and a neighbour (`n`: a button,
 * a link, a frame whose link targets the top page, or a link behind a script of the page that
 * listens on the window first) that moves onto it on the first mousemove: the click's own.
 * `self`: the link is `href="#"` and the neighbour, a frame, reloads the top page. `submit`: a
 * form's submit button (no `formaction`) shakes instead, and nothing moves onto it.
 */
function trapPage(n: string): string {
  const neighbour =
    n === "button"
      ? `<button id="theirs" class="n" onclick="document.title = 'theirs'">Theirs</button>`
      : n === "frame" || n === "frame-slow"
        ? `<iframe id="theirs" class="n" src="/frame-link${n === "frame-slow" ? "-slow" : ""}"></iframe>`
        : n === "self"
          ? `<iframe id="theirs" class="n" src="/frame-reload"></iframe>`
          : n === "submit"
            ? `<span id="theirs" class="n">Theirs</span>`
            : `<a id="theirs" class="n" href="/landed-theirs${n === "script-slow" ? "-slow" : ""}">Theirs</a>`;
  const mine =
    n === "submit"
      ? `<form action="/landed-mine"><button id="mine">Mine</button></form>`
      : `<a id="mine" href="${n === "self" ? "#" : "/landed-mine"}">Mine</a>`;
  // Not a router that calls pushState (that sends no request): it loads the link's address.
  const script =
    n === "script" || n === "script-slow"
      ? `addEventListener("click", (e) => { const a = document.elementFromPoint(e.clientX, e.clientY)?.closest("a"); if (a) { e.preventDefault(); e.stopImmediatePropagation(); location.href = a.href; } }, true);`
      : "";
  return `<title>trap</title><style>#mine, .n { position: absolute; top: 40px; width: 120px; height: 40px; display: block; border: 0 }
    .n { left: 400px }</style>
    ${mine}${neighbour}
    <script>${script}
      const mine = document.getElementById("mine"), theirs = document.getElementById("theirs");
      let x = 20; (function f() { x = x === 20 ? 21 : 20; mine.style.left = x + "px"; requestAnimationFrame(f); })();
      if (${JSON.stringify(n)} !== "submit") document.addEventListener("mousemove", () => { theirs.style.left = "15px"; theirs.style.width = "140px"; theirs.style.zIndex = "5"; }, { once: true });
    </script>`;
}

/**
 * Pages for the tests, on 127.0.0.1. `requested` maps each path and query to when it was last
 * asked for, and `count` to how many times.
 */
async function site(): Promise<{
  url: string;
  requested: Map<string, number>;
  count: Map<string, number>;
  close(): Promise<void>;
}> {
  const requested = new Map<string, number>();
  const count = new Map<string, number>();
  const pages: Record<string, string> = {
    "/plain": "<title>plain</title><p>plain page</p>",
    "/workers": `<title>workers</title><script>new Worker("/static/worker.js"); new SharedWorker("/static/shared.js");</script>`,
    // A password the page puts in its field after it loaded, so the navigation's snapshot did not
    // read it. The tests wait 2.5 s without a snapshot, which would read it before the script.
    "/late-password": `<title>password</title><input id="password" type="password"><script>setTimeout(() => { document.querySelector('#password').value = 'late-password-' + (new URLSearchParams(location.search).get('n') ?? '7391'); }, 1500);</script>`,
    "/a": "<title>page A</title><h1>Page A</h1>",
    "/b": "<title>page B</title><h1>Page B</h1>",
    // A page that opens a window 3.5 s after it loads, when the tool call that loaded it is
    // usually over (the test turns Chrome's popup blocker off, so no click is needed).
    "/delayed-popup": `<title>delayed</title><script>setTimeout(() => window.open('/plain?ad'), 3500)</script>delayed`,
    "/link": `<title>link</title><a href="/b" target="_blank">Open B</a><button onclick="document.title='clicked'">Press</button>`,
    "/covered": `<title>covered</title><button id="save" onclick="document.title='saved'">Save</button>
      <div class="cookie-banner" role="dialog" aria-label="We use cookies" style="position:fixed;inset:0;background:#fff">
        <p>We use cookies</p><button>Accept all</button><button>Reject</button></div>`,
    "/fading": `<title>fading</title><button id="go" onclick="document.title='clicked'">Go</button>
      <div id="veil" style="position:fixed;inset:0;background:#fff"></div>
      <script>setTimeout(() => document.getElementById("veil").remove(), 150);</script>`,
    "/disabled": `<title>disabled</title><button id="go" disabled>Continue</button>`,
    // A form whose server answers after the action timeout: the click is done, the page is loading.
    "/slow-form": `<title>slow form</title><form action="/api/slow-page" method="post"><button id="send">Send</button></form>`,
    // A link a carousel keeps moving: it is never still for two frames.
    "/carousel": `<title>carousel</title><style>@keyframes slide { from { transform: translateX(0) } to { transform: translateX(200px) } }
      .track { animation: slide 3s linear infinite alternate }</style>
      <div class="track"><a href="#" id="login" onclick="document.title = 'clicked'; return false">Sign in</a></div>
      <div class="track" style="position: relative"><a href="#" id="under" onclick="document.title = 'wrong'; return false">Under</a>
        <div style="position: absolute; inset: 0; background: white">cover</div></div>`,
    // A target that never holds still, and a neighbour that moves onto it on the click's own
    // mousemove, so the press lands on the neighbour every time: a button, a link, a frame whose
    // link targets the top page, or a link behind a script of the page that listens first.
    "/frame-link": `<a href="/landed-theirs" target="_top" style="display:block;position:fixed;inset:0">Theirs</a>`,
    // The same, to a page that answers after the click's own timeout.
    "/frame-link-slow": `<a href="/landed-theirs-slow" target="_top" style="display:block;position:fixed;inset:0">Theirs</a>`,
    "/frame-reload": `<a href="/trap?n=self" target="_top" style="display:block;position:fixed;inset:0">Theirs</a>`,
    "/landed-mine": "<title>landed mine</title><p>mine</p>",
    "/landed-theirs": "<title>landed theirs</title><p>theirs</p>",
    "/hidden": `<title>hidden</title><nav class="menu" aria-label="Menu" style="display:none"><a id="settings" href="/b">Settings</a></nav>`,
    "/form": `<title>Sign up</title><h1>Sign up</h1>
      <form onsubmit="event.preventDefault(); fetch('/api/save').then(() => document.getElementById('out').textContent = 'Saved ' + document.getElementById('name').value)">
        <label>Name <input id="name"></label>
        <label>Plan <select id="plan"><option>Free</option><option>Pro</option></select></label>
        <label><input id="agree" type="checkbox"> I agree</label>
        <button id="submit">Save</button>
      </form><p id="out"></p>`,
    "/api/save": "{}",
    // The page notes any change to its body in the title: the wait after an action must not make one.
    "/still": `<title>quiet</title><button id="noop">Noop</button>
      <button id="load" onclick="fetch('/api/slow').then((r) => r.text()).then((t) => { document.title = t; })">Load</button>
      <a id="file" href="/api/file">Export</a>
      <button id="ask" onclick="if (confirm('Delete it?')) document.title = 'confirmed'">Delete</button>
      <script>new MutationObserver(() => { document.title = "mutated"; }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });</script>`,
    // A page whose actions change it in place: a field, a section shown, an item removed.
    "/changes": `<title>changes</title><main><h1>Changes</h1>
      <label>Name <input id="name"></label>
      <button onclick="document.getElementById('more').hidden = false">Show details</button>
      <button onclick="document.getElementById('i3').remove()">Remove item 3</button>
      <section id="more" hidden aria-label="Details"><h2>Details</h2><a href="/d">Read the details</a></section>
      <ul>${Array.from({ length: 30 }, (_, i) => `<li id="i${i + 1}"><a href="/i/${i + 1}">Item ${i + 1}</a> costs $${i + 10}</li>`).join("")}</ul></main>`,
    // Every kind of element a snapshot shows: wrappers, a table, a list, a nameless link, a
    // clickable div, names with colons and quotes, form fields.
    "/mixed": `<title>mixed</title><header><nav aria-label="Main"><a href="/a">Home</a> | <a href="/b">Docs</a></nav></header>
      <main><h1>Orders</h1><div><div><div><span>Open orders: 3</span></div></div></div>
      <table><tr><td>1.</td><td><a href="/a?id=1">Order "A": shipped</a></td><td><button>Cancel</button></td></tr>
        <tr><td>2.</td><td><a href="/a?id=2">Order B</a></td><td><button>Cancel</button></td></tr></table>
      <ul><li><a href="/b"><img src="data:," alt=""></a></li><li><div style="cursor:pointer" onclick="1">Expand</div></li></ul>
      <label>Search: <input type="search"></label><label><input type="radio" name="r">Fast</label>
      <select aria-label="Sort"><option>New</option></select><textarea aria-label="Note"></textarea></main>`,
    // A page longer than a compact snapshot shows: its snapshot is a table of contents.
    "/long": `<title>long</title><h1>Guide</h1><p>Intro text.</p>${Array.from(
      { length: 12 },
      (_, i) =>
        `<h2>Chapter ${i + 1}</h2>${Array.from({ length: 80 }, (_, j) => `<p>Chapter ${i + 1} line ${j + 1} with <a href="/a?c=${i}&l=${j}">a link</a>.</p>`).join("")}`,
    ).join("")}`,
    "/res": `<title>resources</title><link rel="stylesheet" href="/static/app.css"><link rel="stylesheet" href="/static/nostore.css">
      <script src="/static/cookie.js"></script><script src="/promo/ad.js"></script><img src="/static/logo.svg" alt="logo"><h1>Resources</h1>`,
    // Timer ticks in each of the last whole seconds (oldest first, the running second left out),
    // and whether the page was ever hidden, kept in the DOM (a stock tool's evaluate runs in an
    // isolated world).
    "/busy": `<title>busy</title><script>
      document.addEventListener("visibilitychange", () => { if (document.hidden) document.documentElement.dataset.hidden = "seen"; });
      const counts = new Map();
      (function tick() {
        const second = Math.floor(performance.now() / 1000);
        counts.set(second, (counts.get(second) ?? 0) + 1);
        for (const s of counts.keys()) if (s < second - 6) counts.delete(s);
        const done = [];
        for (let s = second - 6; s < second; s++) done.push(counts.get(s) ?? 0);
        document.documentElement.dataset.seconds = done.join(",");
        setTimeout(tick, 4);
      })();
    </script>busy`,
  };
  const server: Server = createServer((req, res) => {
    requested.set(req.url ?? "/", Date.now());
    count.set(req.url ?? "/", (count.get(req.url ?? "/") ?? 0) + 1);
    if (req.url === "/api/file") {
      res.writeHead(200, { "content-type": "text/csv", "content-disposition": 'attachment; filename="export.csv"' });
      res.end("a,b\n");
      return;
    }
    if (req.url === "/landed-theirs-slow") {
      // Answers after the one click on a moving target gives up waiting for the page it started.
      setTimeout(() => {
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.end("<title>landed theirs</title><p>theirs</p>");
      }, 3000);
      return;
    }
    if (req.url === "/api/slow-page") {
      // The page a form posts to answers only after the action timeout of the test that uses it.
      setTimeout(() => res.end("<title>sent</title><p>sent</p>"), 3000);
      return;
    }
    if (req.url === "/api/slow") {
      // Answers a while after the click that asked for it, as a busy API does.
      setTimeout(() => res.end("loaded"), 1200);
      return;
    }
    const file = STATIC[req.url ?? ""];
    if (file) {
      res.writeHead(200, { "content-type": file.type, ...file.headers });
      res.end(file.body);
      return;
    }
    res.setHeader("content-type", "text/html; charset=utf-8");
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === "/trap") {
      res.end(trapPage(url.searchParams.get("n") ?? "button"));
      return;
    }
    res.end(pages[url.pathname] ?? "<title>404</title>");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}`,
    requested,
    count,
    close: () => new Promise((r) => server.close(() => r())),
  };
}

describe.skipIf(reason !== undefined)(
  reason ? `browser tools on real Chrome (skipped: ${reason})` : "browser tools on real Chrome",
  () => {
    it("closes a popup that opens after the tool call ended, and keeps the window a click opened", async () => {
      const web = await site();
      onTestFinished(() => web.close());
      // New windows can take seconds on CI runners: give the clicks that open one time. Chrome's
      // popup blocker would make the delayed popup depend on a click's user activation, which
      // expires on a slow runner; turned off here, the page opens it from a timer.
      const config = join(sb.home, "popup-config.json");
      writeFileSync(config, JSON.stringify({ browser: { launchOptions: { args: ["--disable-popup-blocking"] } } }));
      const client = await start("popups", ["--timeout-action", "20000", "--config", config]);
      await call(client, "browser_navigate", { url: `${web.url}/link` });
      const opened = await call(client, "browser_click", { target: "a", element: "Open B link" });
      expect(opened).toMatch(/^- 1: /m);

      await call(client, "browser_navigate", { url: `${web.url}/delayed-popup` });
      const ended = Date.now();
      // Wait for the popup's request without a tool call (a call would make it the agent's).
      const deadline = ended + 30_000;
      while (!web.requested.has("/plain?ad") && Date.now() < deadline) await sleep(100);
      const at = web.requested.get("/plain?ad");
      expect(at, "the page opened its popup").toBeDefined();
      await sleep(1_000);
      const list = await call(client, "browser_tabs", { action: "list" });
      if (at! - ended > POPUP_GRACE_MS + 250) {
        expect(list).toContain(`closed a popup that ${web.url}/delayed-popup opened while no tool call was running`);
        expect(list).not.toContain("?ad");
        expect(list.match(/^- \d+:/gm)).toHaveLength(2);
      } else {
        // A slow runner ended the click late: the popup came within the grace period, so it is the
        // agent's and stays.
        expect(list).toContain("?ad");
      }
    }, 120_000);

    it("keeps at most --max-tabs pages, closing the least recently used", async () => {
      const web = await site();
      onTestFinished(() => web.close());
      const client = await start("cap", ["--max-tabs", "2"]);
      await call(client, "browser_navigate", { url: `${web.url}/a` });
      await call(client, "browser_tabs", { action: "new", url: `${web.url}/b` });
      const third = await call(client, "browser_tabs", { action: "new", url: `${web.url}/plain` });
      expect(third).toContain(`closed the least recently used tab (${web.url}/a): more than 2 were open`);
      const list = await call(client, "browser_tabs", { action: "list" });
      expect(list.match(/^- \d+:/gm)).toHaveLength(2);
      expect(list).toContain("[page B]");
      expect(list).toContain("(current) [plain]");
    }, 60_000);

    it("parks an unused tab on about:blank, loads it again when selected, and closes a tab unused past close", async () => {
      const web = await site();
      onTestFinished(() => web.close());
      writeIdentitySettings("parking", { tabs: { park: "2s", close: "8s" } }, sb.env);
      const client = await start("parking");
      await call(client, "browser_navigate", { url: `${web.url}/a` });
      await call(client, "browser_tabs", { action: "new", url: `${web.url}/b` });
      // The tab governor runs on a timer: on a loaded runner the park can come seconds late, so
      // list the tabs until it shows (listing never uses the tab that should park).
      const list = await listUntil(client, (t) => t.includes("(parked, was"), 2_000);
      expect(list.last).toContain(
        `- 0: [](about:blank) (parked, was ${web.url}/a: selecting it loads that page again)`,
      );
      expect(list.all).toContain(`parked a tab unused for`);

      const selected = await call(client, "browser_tabs", { action: "select", index: 0 });
      expect(selected).toContain(`loaded ${web.url}/a again in a tab that was parked`);
      expect(selected).toContain("- 0: (current) [page A]");
      const snap = await call(client, "browser_snapshot");
      expect(snap).toContain('heading "Page A"');

      // Tab 1 (page B) is not used from here on; tab 0 stays current.
      const after = await listUntil(client, (t) => t.match(/^- \d+:/gm)?.length === 1, 8_000);
      expect(after.all).toMatch(/closed a tab unused for \d+ seconds \(/);
      expect(after.last.match(/^- \d+:/gm)).toHaveLength(1);
    }, 90_000);

    it("says which element covers the target of a failed click, and what the page offers to close it", async () => {
      const web = await site();
      onTestFinished(() => web.close());
      const client = await start("diagnose", ["--timeout-action", "1500"]);
      await call(client, "browser_navigate", { url: `${web.url}/covered` });
      const res = await client.callTool({
        name: "browser_click",
        arguments: { target: "#save", element: "Save button" },
      });
      expect(res.isError).toBe(true);
      const text = textOf(res);
      expect(text).toContain(
        '### Error\nELEMENT_COVERED: Could not click button "Save" (button#save), #save: dialog "We use cookies" (div.cookie-banner) covers it and would get the click instead.',
      );
      expect(text).toContain('Next: close or answer that element first (it has "Accept all", "Reject")');
      // Named before the call ran, not after Playwright's action timeout.
      expect(text).toContain("turno: the call did not run: the target is covered");

      // Not in the way: an overlay that goes within 300 ms.
      await call(client, "browser_navigate", { url: `${web.url}/fading` });
      const fading = await client.callTool({ name: "browser_click", arguments: { target: "#go" } });
      expect(fading.isError, textOf(fading)).toBeFalsy();
      expect(await call(client, "browser_evaluate", { function: "() => document.title" })).toContain("clicked");

      await call(client, "browser_navigate", { url: `${web.url}/disabled` });
      expect(textOf(await client.callTool({ name: "browser_click", arguments: { target: "#go" } }))).toContain(
        'ELEMENT_DISABLED: Could not click button "Continue" (button#go), #go: it is disabled.',
      );
      await call(client, "browser_navigate", { url: `${web.url}/hidden` });
      expect(textOf(await client.callTool({ name: "browser_click", arguments: { target: "#settings" } }))).toContain(
        'ELEMENT_HIDDEN: Could not click link "Settings" (a#settings), #settings: it is not visible (navigation "Menu" (nav.menu) hides it).',
      );

      // JSON results keep their shape.
      await call(client, "browser_navigate", { url: `${web.url}/covered` });
      const json = await client.callTool({
        name: "browser_click",
        arguments: { target: "#save", _meta: { json: true } },
      });
      const payload = JSON.parse(textOf(json)) as { isError: boolean; code: string; error: string; cover: unknown };
      expect(payload).toMatchObject({
        isError: true,
        code: "ELEMENT_COVERED",
        cover: { role: "dialog", name: "We use cookies", selector: "div.cookie-banner" },
      });
      expect(payload.error).toMatch(/^ELEMENT_COVERED: Could not click button "Save" .* covers it/);
    }, 60_000);

    it("redacts a field's value a script returns as the page opens a dialog, in a batch too", async () => {
      // Without recordings the fields were read only after the call, which the dialog skips. Since
      // the storage read withholds a script's result while a dialog holds the page, this mostly
      // guards that the value never shows, withheld or masked, on all three script paths.
      writeIdentitySettings("redact-dialog", { record: { flows: false, traces: false, screenshots: false } }, sb.env);
      sb.env.TURNO_BROWSER_PAGE_SCRIPTS = "on";
      const client = await start("redact-dialog");
      const web = await site();
      onTestFinished(() => web.close());
      const script =
        "() => { const value = document.querySelector('#password').value; setTimeout(() => alert('hold'), 0); return value; }";
      for (const [n, run] of [
        ["7391", () => client.callTool({ name: "browser_evaluate", arguments: { function: script } })],
        ["6513", () => client.callTool({ name: "browser_evaluate_page", arguments: { function: script } })],
        [
          "8402",
          () =>
            client.callTool({
              name: "browser_batch",
              arguments: { actions: [{ tool: "browser_evaluate", arguments: { function: script } }] },
            }),
        ],
      ] as const) {
        // The value comes after the navigation's snapshot, so nothing read it before the script.
        const loaded = await call(client, "browser_navigate", { url: `${web.url}/late-password?n=${n}` });
        expect(loaded).not.toContain("[sensitive field]");
        await sleep(2500);
        const out = textOf(await run());
        expect(out).not.toContain(`late-password-${n}`);
        expect(out).toMatch(/\[sensitive field\]|its result is not shown/);
        // The dialog was open when the call ended (`call` fails on a call that errs).
        await call(client, "browser_handle_dialog", { accept: true });
      }
    }, 45_000);

    it("redacts a field's value a script changes and returns in the same call", async () => {
      const client = await start("redact-changed");
      const web = await site();
      onTestFinished(() => web.close());
      await call(client, "browser_navigate", { url: `${web.url}/late-password` });
      await sleep(2500);
      // The read before the call knows the old value; the one after it learns the new one.
      const ran = await client.callTool({
        name: "browser_run_code_unsafe",
        arguments: {
          code: "async (page) => page.$eval('#password', (e) => { e.value = [...e.value].reverse().join(''); return e.value; })",
        },
      });
      expect(textOf(ran)).not.toContain("1937-drowssap-etal");
      expect(textOf(ran)).toContain("[sensitive field]");
    }, 30_000);

    it("answers a click that was done as done, and clicks a target that never stops moving", async () => {
      const web = await site();
      onTestFinished(() => web.close());
      const client = await start("action-truth", ["--timeout-action", "1500"]);

      // The click is done and the page it started answers after the action timeout.
      await call(client, "browser_navigate", { url: `${web.url}/slow-form` });
      const sent = await client.callTool({ name: "browser_click", arguments: { target: "#send", element: "Send" } });
      expect(sent.isError, textOf(sent)).toBeFalsy();
      expect(textOf(sent)).toMatch(/^### Result\nThe click was done\. It started loading a page that had not answered/);
      expect(textOf(sent)).not.toMatch(/ELEMENT_/);
      await call(client, "browser_wait_for", { text: "sent" });

      // A link a carousel keeps moving: clicked where it is, once nothing covers that point.
      await call(client, "browser_navigate", { url: `${web.url}/carousel` });
      const moving = await client.callTool({
        name: "browser_click",
        arguments: { target: "#login", element: "Sign in" },
      });
      expect(moving.isError, textOf(moving)).toBeFalsy();
      expect(textOf(moving)).toMatch(/^### Result\nClicked link "Sign in" \(a#login\), #login where it was:/);
      expect(await call(client, "browser_evaluate", { function: "() => document.title" })).toContain("clicked");

      // The neighbour moves onto the target on the click's own mousemove, so the press lands on it.
      // A button or a link there: the click is cancelled and named, the page stays as it was.
      for (const [n, named] of [
        ["button", 'button#theirs "Theirs"'],
        ["link", 'a#theirs "Theirs"'],
      ] as const) {
        await call(client, "browser_navigate", { url: `${web.url}/trap?n=${n}` });
        const res = await client.callTool({ name: "browser_click", arguments: { target: "#mine" } });
        expect(res.isError, textOf(res)).toBe(true);
        expect(textOf(res)).toContain(`landed on ${named} instead. turno cancelled that click`);
        const state = await call(client, "browser_evaluate", {
          function: "() => location.pathname + ' ' + document.title",
        });
        expect(state, n).toContain("/trap trap");
      }
      // A frame whose link navigates the top page, or a script that listens first: turno sees
      // none of the click's events and the page goes elsewhere, so it is not reported as Clicked.
      // On a slow machine the page it goes to can answer after the click's own timeout: the click
      // was made all the same, so it is still unconfirmed, never "no longer on the page".
      // The answer then says that page is still loading and to wait for it: a snapshot would still
      // show the page from before the click.
      for (const n of ["frame", "script", "frame-slow", "script-slow"]) {
        await call(client, "browser_navigate", { url: `${web.url}/trap?n=${n}` });
        const res = await client.callTool({ name: "browser_click", arguments: { target: "#mine" } });
        expect(res.isError, `${n}: ${textOf(res)}`).toBe(true);
        expect(textOf(res)).toMatch(/ELEMENT_NOT_STABLE: .*cannot confirm the click reached it/s);
        if (n.endsWith("-slow")) {
          expect(textOf(res), n).toContain("keeps loading in this tab");
          expect(textOf(res), n).toMatch(/\nNext: wait for that page to load \(browser_wait_for\)/);
        }
        await call(client, "browser_wait_for", { text: "theirs" });
      }
      // The target's own address is this page (href="#") and the neighbour reloads it: a request
      // to that address proves nothing, so it is not reported as Clicked either.
      await call(client, "browser_navigate", { url: `${web.url}/trap?n=self` });
      const self = await client.callTool({ name: "browser_click", arguments: { target: "#mine" } });
      expect(self.isError, textOf(self)).toBe(true);
      expect(textOf(self)).toMatch(/cannot confirm the click reached it: .*goes to this same page/s);
      // A form's submit button with no formaction of its own: the form's address is its own.
      await call(client, "browser_navigate", { url: `${web.url}/trap?n=submit` });
      const submit = await client.callTool({ name: "browser_click", arguments: { target: "#mine" } });
      expect(submit.isError, textOf(submit)).toBeFalsy();
      expect(textOf(submit)).toMatch(/Clicked .* where it was/);
      await call(client, "browser_wait_for", { text: "mine" });
      await call(client, "browser_navigate", { url: `${web.url}/carousel` });

      // Moving and covered: no click, the error names the cover.
      const under = await client.callTool({ name: "browser_click", arguments: { target: "#under" } });
      expect(under.isError).toBe(true);
      expect(textOf(under)).toMatch(/ELEMENT_COVERED|ELEMENT_NOT_STABLE/);
      expect(await call(client, "browser_evaluate", { function: "() => document.title" })).not.toContain("wrong");

      // JSON keeps its shape.
      await call(client, "browser_navigate", { url: `${web.url}/carousel` });
      const json = await client.callTool({
        name: "browser_click",
        arguments: { target: "#login", _meta: { json: true } },
      });
      expect(JSON.parse(textOf(json))).toMatchObject({ result: expect.stringMatching(/^Clicked link "Sign in"/) });
    }, 150_000);

    it("runs a batch of actions in one call, with one snapshot at the end", async () => {
      const web = await site();
      onTestFinished(() => web.close());
      const client = await start("batch");
      const text = await call(client, "browser_batch", {
        actions: [
          { tool: "browser_navigate", arguments: { url: `${web.url}/form` } },
          { tool: "browser_type", arguments: { target: "#name", text: "Alice" }, expect: { value: "Alice" } },
          { tool: "browser_select_option", arguments: { target: "#plan", values: ["Pro"] }, expect: { value: "Pro" } },
          { tool: "browser_click", arguments: { target: "#agree" }, expect: { value: "true" } },
          { tool: "browser_click", arguments: { target: "#submit" }, expect: { text: "Saved Alice" } },
          { tool: "browser_wait_for", arguments: { text: "Saved Alice" } },
        ],
        snapshot: true,
      });
      expect(text).toMatch(/### Batch\n1\. browser_navigate http:\/\/127\.0\.0\.1:\d+\/form: ok/);
      expect(text).toContain("6. browser_wait_for Saved Alice: ok");
      expect(text.match(/### Snapshot/g)).toHaveLength(1);
      expect(text).toContain("Saved Alice");
      expect(text).toMatch(/checkbox "I agree" \[checked\]/);

      const failed = await client.callTool({
        name: "browser_batch",
        arguments: {
          actions: [
            { tool: "browser_navigate", arguments: { url: `${web.url}/covered` } },
            { tool: "browser_click", arguments: { target: "#save" } },
            { tool: "browser_press_key", arguments: { key: "Enter" } },
          ],
        },
      });
      expect(failed.isError).toBe(true);
      expect(textOf(failed)).toMatch(
        /^### Error\nAction 2 of 3 \(browser_click #save\) failed; the last action did not run\.\nELEMENT_COVERED: Could not click button "Save"/,
      );
    }, 90_000);

    it("reads one value from each of several pages in one batch, and hints at it on the third page opened one call each", async () => {
      const web = await site();
      onTestFinished(() => web.close());
      const client = await start("batch-read");
      const pages = ["/form", "/covered", "/form"];
      const firstTwo = [];
      for (const path of pages.slice(0, 2))
        firstTwo.push(await call(client, "browser_navigate", { url: `${web.url}${path}` }));
      for (const t of firstTwo) expect(t).not.toContain("### Hint");
      const third = await call(client, "browser_navigate", { url: `${web.url}${pages[2]}` });
      expect(third).toContain("### Hint\nThis is the third page you opened one call at a time.");
      expect(await call(client, "browser_navigate", { url: `${web.url}/covered` })).not.toContain("### Hint");
      // What the hint offers works: each find's matches come back on its own line.
      const text = await call(client, "browser_batch", {
        actions: [
          { tool: "browser_navigate", arguments: { url: `${web.url}/form` } },
          { tool: "browser_find", arguments: { text: "Sign up" } },
          { tool: "browser_navigate", arguments: { url: `${web.url}/covered` } },
          { tool: "browser_find", arguments: { text: "Save" } },
        ],
      });
      expect(text).toMatch(/2\. browser_find Sign up: ok\n {3}.*Sign up/);
      expect(text).toMatch(/4\. browser_find Save: ok\n {3}.*Save/);
    }, 90_000);

    it("returns compact snapshots that keep every interactive ref, a table of contents for a long page, and parts by ref", async () => {
      const web = await site();
      onTestFinished(() => web.close());
      const client = await start("compact");
      const refs = (text: string) =>
        [...text.matchAll(/^\s*- '?(\w+)(?: "(?:[^"\\]|\\.)*")?[^\n]*?\[ref=(\w+)\]([^\n]*)$/gm)]
          .filter((m) => INTERACTIVE_ROLES.has(m[1]!) || m[0].includes("[cursor=pointer]"))
          .map((m) => m[2]);
      await call(client, "browser_navigate", { url: `${web.url}/mixed` });
      const compact = await call(client, "browser_snapshot");
      const full = await call(client, "browser_read", { full: true });
      expect(refs(full).length).toBeGreaterThan(8);
      expect(refs(compact).sort()).toEqual(refs(full).sort());
      expect(compact.length).toBeLessThan(full.length);
      // The click works on a ref the compact snapshot shows.
      const cancel = /button "Cancel" \[ref=(\w+)\]/.exec(compact)?.[1];
      await call(client, "browser_click", { target: cancel! });

      await call(client, "browser_navigate", { url: `${web.url}/long` });
      const toc = await call(client, "browser_snapshot");
      expect(toc).toContain("table of contents");
      expect(toc).not.toContain("Chapter 7 line 30");
      const chapter = /heading "Chapter 7" \[level=2\] \[ref=(\w+)\]/.exec(toc)?.[1];
      const part = await call(client, "browser_read", { target: chapter! });
      expect(part).toContain("Chapter 7 line 30");
      expect(part).not.toContain("Chapter 8 line 1 ");
    }, 90_000);

    it("answers an action that stays on the page with its changes, which rebuild the page exactly", async () => {
      const web = await site();
      onTestFinished(() => web.close());
      const client = await start("delta");
      const yaml = (text: string) => /```yaml\n([\s\S]*?)\n?```/.exec(text)?.[1] ?? "";
      await call(client, "browser_navigate", { url: `${web.url}/changes` });
      const page = yaml(await call(client, "browser_snapshot"));
      const ref = (role: string, name: string) =>
        new RegExp(`${role} "${name}"[^\\n]*\\[ref=(\\w+)\\]`).exec(page)![1]!;
      // Typing answers as upstream does, with no page: its change comes with the next action's.
      expect(yaml(await call(client, "browser_type", { target: ref("textbox", "Name"), text: "Alice" }))).toBe("");
      const changes = yaml(await call(client, "browser_click", { target: ref("button", "Show details") }));
      const now = yaml(await call(client, "browser_read"));
      expect(changes).toMatch(/^# Changes since the last snapshot of this page/);
      expect(changes.length).toBeLessThan(now.length / 2);
      expect(applyDelta(page, changes)).toBe(now);
      // A change inside the long list is most of the page, and a navigation is another page: both
      // answer as upstream does.
      expect(yaml(await call(client, "browser_click", { target: ref("button", "Remove item 3") }))).toBe("");
      expect(yaml(await call(client, "browser_navigate", { url: `${web.url}/mixed` }))).toBe("");
    }, 90_000);

    it("waits after an action only until the page is done with it, and for the request it started", async () => {
      const web = await site();
      onTestFinished(() => web.close());
      // A settle of 8 s: a fixed wait would hold every click at least that long, and the limit
      // below is half of it. The click itself (the call, the cursor's way to the button) took up
      // to about 2.5 s on loaded macOS and ubuntu runners, so a 3 s settle left no room between
      // the two; the result is the same either way, a fixed wait is still at least twice the
      // limit.
      writeIdentitySettings("adaptive", { settle: "8s" }, sb.env);
      const limit = 4000;
      const client = await start("adaptive");
      await call(client, "browser_navigate", { url: `${web.url}/still` });
      const elapsed = async (target: string) => {
        const t0 = performance.now();
        const text = await call(client, "browser_click", { target });
        return { text, ms: performance.now() - t0 };
      };
      const { text: quick, ms } = await elapsed("#noop");
      expect(ms).toBeLessThan(limit);
      // The wait looked at the page without changing it.
      expect(quick).toContain("- Page Title: quiet");
      // The request the click started answers 1.2 s later; the result shows what it brought.
      expect(await call(client, "browser_click", { target: "#load" })).toContain("- Page Title: loaded");
      // A link that downloads a file navigates nowhere: its request never finishes as a page.
      expect((await elapsed("#file")).ms).toBeLessThan(limit);
    }, 90_000);

    it("says in a JSON result how the wait after the action ended, and leaves the text result as it was", async () => {
      const web = await site();
      onTestFinished(() => web.close());
      const client = await start("waits");
      await call(client, "browser_navigate", { url: `${web.url}/still` });
      const res = await client.callTool({
        name: "browser_click",
        arguments: { target: "#load", _meta: { json: true } },
      });
      expect(res.isError ?? false, textOf(res)).toBe(false);
      const wait = (JSON.parse(textOf(res)) as { turno?: { wait?: Record<string, unknown> } }).turno?.wait;
      expect(wait, textOf(res)).toMatchObject({
        outcome: "settled",
        requests: 1,
        ignored: 0,
        pending: 0,
        navigated: false,
      });
      // The request answers 1.2 s after the click and was still pending when the action ended: the
      // wait covered it, as "settled" with no request pending says. Its ms count from the action's
      // end, which on a busy runner comes after the request started, so they are not bounded here.
      expect(await call(client, "browser_click", { target: "#noop" })).not.toMatch(/turno|### Wait|settled/);
    }, 90_000);

    it("answers a dialog a click opened while the agent cursor draws and steps are recorded", async () => {
      const web = await site();
      onTestFinished(() => web.close());
      // The page runs no script while the dialog is open: nothing may wait on it until it is answered.
      writeIdentitySettings("asks", { cursor: "on", record: { screenshots: true } }, sb.env);
      const client = await start("asks");
      await call(client, "browser_navigate", { url: `${web.url}/still` });
      const t0 = performance.now();
      expect(await call(client, "browser_click", { target: "#ask" })).toContain('"confirm" dialog');
      expect(performance.now() - t0).toBeLessThan(4000);
      expect(await call(client, "browser_handle_dialog", { accept: true })).toContain("- Page Title: confirmed");
    }, 90_000);

    it("blocks what identity.json lists and serves cacheable static files from the identity's own disk cache", async () => {
      const web = await site();
      onTestFinished(() => web.close());
      const n = (path: string) => web.count.get(path) ?? 0;
      writeIdentitySettings("res-a", { block: { types: ["image"], patterns: ["*/promo/*"] }, cache: {} }, sb.env);
      const load = async (client: Client) => {
        await call(client, "browser_navigate", { url: `${web.url}/res` });
        await sleep(500); // the body is stored when the request finishes
      };
      let client = await start("res-a");
      await load(client);
      await load(client);
      expect(n("/res")).toBe(2);
      expect(n("/static/app.css")).toBe(1);
      expect(n("/static/nostore.css")).toBe(2);
      expect(n("/static/cookie.js")).toBe(2);
      expect(n("/static/logo.svg")).toBe(0);
      expect(n("/promo/ad.js")).toBe(0);
      // The cached stylesheet still applies.
      expect(
        await call(client, "browser_evaluate", {
          function: "() => getComputedStyle(document.querySelector('h1')).color",
        }),
      ).toContain("rgb(0, 128, 0)");

      // The cache is on disk: a new server for the same identity uses it.
      await client.close();
      client = await start("res-a");
      await load(client);
      expect(n("/static/app.css")).toBe(1);
      const dir = join(identityStateDir("res-a", sb.env), "resource-cache");
      expect(readdirSync(dir).some((f) => f.endsWith(".json"))).toBe(true);
      expectMode(dir, 0o700);

      // Never across identities, and nothing blocked without a block setting.
      writeIdentitySettings("res-b", { cache: {} }, sb.env);
      const other = await start("res-b");
      await load(other);
      expect(n("/static/app.css")).toBe(2);
      expect(n("/static/logo.svg")).toBe(1);
      expect(n("/promo/ad.js")).toBe(1);
    }, 90_000);

    it("blocks without a route, so Chrome keeps its HTTP cache, and blocks in a cross-site iframe too", async () => {
      const web = await site();
      onTestFinished(() => web.close());
      const n = (path: string) => web.count.get(path) ?? 0;
      writeIdentitySettings("res-c", { block: { types: ["image"], patterns: ["*/promo/*"] } }, sb.env);
      const client = await start("res-c");
      for (let i = 0; i < 2; i++) {
        await call(client, "browser_navigate", { url: `${web.url}/res` });
        await sleep(300);
      }
      expect(n("/res")).toBe(2);
      // Chrome's HTTP cache served the second load: a route would have turned it off.
      expect(n("/static/app.css")).toBe(1);
      expect(n("/static/cookie.js")).toBe(1);
      expect(n("/static/nostore.css")).toBe(2);
      expect(n("/static/logo.svg")).toBe(0);
      expect(n("/promo/ad.js")).toBe(0);
      // The same page in an iframe of another site (localhost against 127.0.0.1: its own process).
      await call(client, "browser_evaluate", {
        function: `() => new Promise((done) => { const f = document.createElement("iframe"); f.onload = () => done(true); f.src = location.href.replace("127.0.0.1", "localhost"); document.body.append(f); })`,
      });
      await sleep(300);
      expect(n("/res")).toBe(3);
      expect(n("/static/logo.svg")).toBe(0);
      expect(n("/promo/ad.js")).toBe(0);
    }, 90_000);

    it("blocks a dedicated and a shared worker's requests too, by type and by pattern", async () => {
      const web = await site();
      onTestFinished(() => web.close());
      const n = (path: string) => web.count.get(path) ?? 0;
      writeIdentitySettings("res-w", { block: { types: ["font"], patterns: ["*/promo/*"] } }, sb.env);
      const client = await start("res-w");
      await call(client, "browser_navigate", { url: `${web.url}/workers` });
      // Both workers ran: what they may fetch arrived.
      for (let i = 0; i < 40 && (n("/static/w-ok.json") === 0 || n("/static/s-ok.json") === 0); i++) await sleep(100);
      expect(n("/static/w-ok.json")).toBe(1);
      expect(n("/static/s-ok.json")).toBe(1);
      await sleep(300);
      for (const path of ["/promo/w.json", "/promo/s.json", "/static/w.woff2", "/static/s.woff2"])
        expect(n(path), path).toBe(0);
    }, 90_000);

    it("keeps background tabs at full speed by default", async () => {
      const web = await site();
      onTestFinished(() => web.close());
      const client = await start("fullspeed");
      await call(client, "browser_navigate", { url: `${web.url}/busy` });
      await call(client, "browser_tabs", { action: "new", url: `${web.url}/plain` });
      await sleep(4_000);
      await call(client, "browser_tabs", { action: "select", index: 0 });
      const state = await call(client, "browser_evaluate", {
        function: "() => JSON.stringify(document.documentElement.dataset)",
      });
      // Focus emulation keeps it visible, so Chrome never throttles its timers: the page must never
      // have seen itself hidden, which is the condition Chrome throttles on. The tick rate does not
      // tell the two apart on a loaded CI runner (its CPU can starve the timer chain for a whole
      // second, and a throttled tab gets 1 to 10 ticks a second), so it is only checked to show the
      // timer chain kept running while the tab was in the background.
      expect(state).not.toContain("hidden");
      const seconds = (/seconds\\":\\"([\d,]+)/.exec(state)?.[1] ?? "").split(",").map(Number);
      expect(seconds.slice(-4, -1).reduce((a, n) => a + n, 0)).toBeGreaterThan(0);
    }, 60_000);

    it("with --background-throttling, slows a tab in the background and still acts at once on the current tab", async () => {
      const web = await site();
      onTestFinished(() => web.close());
      const client = await start("throttled", ["--background-throttling"]);
      await call(client, "browser_navigate", { url: `${web.url}/busy` });
      await call(client, "browser_tabs", { action: "new", url: `${web.url}/plain` });
      await sleep(4_000);
      await call(client, "browser_tabs", { action: "select", index: 0 });
      // Chrome saw it hidden, so it throttled it (1 to 10 timer ticks a second locally; how much is
      // Chrome's budget, which varies on CI runners).
      expect(
        await call(client, "browser_evaluate", { function: "() => document.documentElement.dataset.hidden" }),
      ).toContain('"seen"');

      // A click that opens a window puts that window in front while the agent stays on its tab;
      // the next action on the agent's tab must not wait for a frame that never comes.
      await call(client, "browser_navigate", { url: `${web.url}/link` });
      await call(client, "browser_click", { target: "a", element: "Open B link" });
      const t0 = Date.now();
      await call(client, "browser_click", { target: "button", element: "Press button" });
      // A click that waited for that frame would hang until a timeout and fail; the bound is loose
      // so a loaded CI runner, which can take a few seconds for any click, does not fail it.
      expect(Date.now() - t0).toBeLessThan(15_000);
      expect(await call(client, "browser_evaluate", { function: "() => document.title" })).toContain('"clicked"');
    }, 60_000);
  },
);
