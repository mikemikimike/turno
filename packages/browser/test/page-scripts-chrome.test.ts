import { type Server, createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { addIdentity } from "../src/identities.js";
import { listRecordings } from "../src/recordings.js";
import { writeIdentitySettings } from "../src/settings.js";
import { vaultAdd, vaultSetSubmit } from "../src/vault.js";
import { chromeUnavailable, stopSandboxProcesses, waitFor } from "./helpers/chrome.js";
import { fakeSecretStore } from "./helpers/fake-secret-store.js";
import { type Sandbox, sandbox } from "./helpers/sandbox.js";

/**
 * `browser_evaluate_page` against a real Google Chrome, through the built server: it runs in the
 * page's own context (its globals and functions, in a frame too, under a CSP without
 * `unsafe-eval`), a value it reads is masked like any other result's, and it is refused on a page
 * browser_login filled.
 */

const pkg = fileURLToPath(new URL("..", import.meta.url));
const bin = join(pkg, "dist", "bin", "mcp.js");
const reason = chromeUnavailable();

const USERNAME = "alice.vault@example.com";
const PASSWORD = 'Pa55 w0rd&<"secret">';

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

async function start(id: string): Promise<Client> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [bin, "--identity", id, "--headless"],
    env: { ...(sb.env as Record<string, string>), TURNO_BROWSER_PAGE_SCRIPTS: "on" },
    cwd: sb.home,
    stderr: "pipe",
  });
  running.push(transport);
  const client = new Client({ name: "page-scripts", version: "0.0.0" });
  await client.connect(transport);
  return client;
}

function textOf(res: unknown): string {
  return ((res as { content: { text?: string }[] }).content ?? []).map((c) => c.text ?? "").join("\n");
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ text: string; error: boolean }> {
  const res = await client.callTool({ name, arguments: args });
  return { text: textOf(res), error: Boolean(res.isError) };
}

/** Selects the tab whose line in the tab list contains `what`. */
async function selectTab(client: Client, what: string): Promise<void> {
  const list = await call(client, "browser_tabs", { action: "list" });
  const line = list.text.split("\n").find((l) => l.includes(what));
  const index = line ? /(\d+)/.exec(line)?.[1] : undefined;
  if (index === undefined) throw new Error(`no tab with ${what}:\n${list.text}`);
  const selected = await call(client, "browser_tabs", { action: "select", index: Number(index) });
  expect(selected.error, selected.text).toBe(false);
}

/**
 * A page that keeps its state in globals, behind a CSP that allows only its own script files; a
 * same-origin frame with a global of its own; a post-back form; a sign-in page. `posted`
 * collects form bodies.
 */
async function site(): Promise<{ url: string; posted: string[]; reports: string[]; close(): Promise<void> }> {
  const posted: string[] = [];
  // What a restored page says about its fields: the length of each value, never a value.
  const reports: string[] = [];
  const form = (extra = "") =>
    `<form method="post" action="/session">
      <label>Email <input name="email" type="email" autocomplete="username"></label>
      <label>Password <input id="pw" name="password" type="password" autocomplete="current-password"></label>
      ${extra}<button>Sign in</button></form>`;
  const pages: Record<string, [string, string]> = {
    "/": [
      "text/html",
      `<title>App</title><script src="/app.js"></script>
       <form method="post" action="/posted"><input type="hidden" name="__EVENTTARGET"></form>
       <button id="main">Main</button><iframe title="inner" src="/frame"></iframe>`,
    ],
    "/app.js": [
      "text/javascript",
      `window.appState = { n: 42 };
       window.__doPostBack = function (t) { var f = document.forms[0]; f.__EVENTTARGET.value = t; f.submit(); };`,
    ],
    "/frame": ["text/html", `<script src="/frame.js"></script><button id="inner">In frame</button>`],
    "/frame.js": ["text/javascript", `window.inner = "frame-global";`],
    // A sign-in page with an in-page anchor and a button that opens an about:blank popup.
    "/login-popup": [
      "text/html",
      `<title>Sign in</title><script src="/popup.js" defer></script><form method="post" action="/session">
        <label>Email <input name="email" type="email" autocomplete="username"></label>
        <label>Password <input name="password" type="password" autocomplete="current-password"></label>
        <button>Sign in</button></form><button id="blank" type="button">Help</button>
        <a href="#bottom">Bottom</a><p id="bottom">End</p>`,
    ],
    "/popup.js": ["text/javascript", `document.getElementById("blank").onclick = () => window.open("", "help");`],
    // The sign-in form in a frame of the site's second origin; its button opens a page of that origin.
    "/login-framed": [
      "text/html",
      `<title>Framed sign in</title><script src="/framed.js" defer></script><form method="post" action="/session">
        <label>Email <input name="email" type="email" autocomplete="username"></label>
        <label>Password <input name="password" type="password" autocomplete="current-password"></label>
        <button>Sign in</button></form><button id="help" type="button">Help</button>`,
    ],
    "/framed.js": [
      "text/javascript",
      `document.getElementById("help").onclick = () => window.open(location.origin + "/blank", "help");`,
    ],
    "/blank": ["text/html", "<title>Help page</title><p>Help</p>"],
    // A sign-in page that says, in its title, when it was restored from the back/forward cache.
    "/login-bf": [
      "text/html",
      `<title>Sign in</title><script src="/bf.js"></script><form method="post" action="/session">
        <label>Email <input name="email" type="email" autocomplete="username"></label>
        <label>Password <input name="password" type="password" autocomplete="current-password"></label>
        <button>Sign in</button></form>`,
    ],
    "/bf.js": [
      "text/javascript",
      `addEventListener("pageshow", (e) => { if (e.persisted) document.title = "restored"; });`,
    ],
    "/inner-button": ["text/html", `<title>Inner</title><button id="inner">Inner</button>`],
    // Sign-in pages of other shapes. Each reports, when it comes back from the back/forward
    // cache, how long the value of each of its text fields is.
    "/report.js": [
      "text/javascript",
      `addEventListener("pageshow", (e) => {
        if (!e.persisted) return;
        const lens = [];
        const walk = (root) => { for (const el of root.querySelectorAll("*")) {
          if (el.tagName === "INPUT" && el.type !== "checkbox" && el.type !== "radio") lens.push(el.value.length);
          if (el.shadowRoot) walk(el.shadowRoot);
        } };
        walk(document);
        fetch("/report?page=" + location.pathname + "&lens=" + lens.join("."));
        document.title = "restored";
      });`,
    ],
    // The fields in the open shadow root of a web component.
    "/login-shadow": [
      "text/html",
      `<title>Sign in</title><script src="/report.js"></script><script src="/shadow.js" defer></script><sign-in></sign-in>`,
    ],
    "/shadow.js": [
      "text/javascript",
      `customElements.define("sign-in", class extends HTMLElement { connectedCallback() {
        this.attachShadow({ mode: "open" }).innerHTML = \`<form method="post" action="/session">
          <label>Email <input name="email" type="email" autocomplete="username"></label>
          <label>Password <input name="password" type="password" autocomplete="current-password"></label>
          <button>Sign in</button></form>\`;
      } });`,
    ],
    // A show-password button that turns the field into a text field.
    "/login-toggle": [
      "text/html",
      `<title>Sign in</title><script src="/report.js"></script><script src="/toggle.js" defer></script>${form(
        `<button id="show" type="button">Show</button>`,
      )}`,
    ],
    "/toggle.js": [
      "text/javascript",
      `document.getElementById("show").onclick = () => { document.getElementById("pw").type = "text"; };`,
    ],
    // Fields in no form.
    "/login-loose": [
      "text/html",
      `<title>Sign in</title><script src="/report.js"></script>
        <label>Email <input name="email" type="email" autocomplete="username"></label>
        <label>Password <input name="password" type="password" autocomplete="current-password"></label>
        <button>Sign in</button>`,
    ],
    // A page whose own pagehide listener, registered first, stops the event.
    "/login-stop": [
      "text/html",
      `<title>Sign in</title><script src="/report.js"></script><script src="/stop.js"></script>${form()}`,
    ],
    "/stop.js": ["text/javascript", `addEventListener("pagehide", (e) => e.stopImmediatePropagation(), true);`],
    // A sign-in page that opens a window keeping its opener, so it cannot enter the back/forward cache.
    "/login-window": [
      "text/html",
      `<title>Sign in</title><script src="/window.js" defer></script>${form(
        `<button id="open" type="button">Help</button>`,
      )}`,
    ],
    "/window.js": ["text/javascript", `document.getElementById("open").onclick = () => window.open("/blank", "help");`],
    // A page that keeps its main thread busy for a while as it loads.
    "/busy": ["text/html", `<title>Busy</title><script src="/busy.js"></script><p>Busy</p>`],
    "/busy.js": ["text/javascript", `const end = Date.now() + 2500; while (Date.now() < end) {}`],
    // A form with a checkbox and radios next to the fields that are filled.
    "/login-options": [
      "text/html",
      `<title>Sign in</title><script src="/report.js"></script>${form(
        `<label><input type="checkbox" name="remember" value="on" checked> Remember</label>
        <label><input type="radio" name="kind" value="a" checked> A</label>
        <label><input type="radio" name="kind" value="b"> B</label>`,
      )}`,
    ],
    "/login": [
      "text/html",
      `<title>Sign in</title><form method="post" action="/session">
        <label>Email <input name="email" type="email" autocomplete="username"></label>
        <label>Password <input name="password" type="password" autocomplete="current-password"></label>
        <button>Sign in</button></form>`,
    ],
  };
  const server: Server = createServer((req, res) => {
    if (req.method === "POST") {
      let body = "";
      req.on("data", (c) => {
        body += c;
      });
      req.on("end", () => {
        posted.push(body);
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.end("<title>Posted</title><h1>Posted</h1>");
      });
      return;
    }
    const asked = new URL(req.url ?? "/", "http://x");
    const path = asked.pathname;
    if (path === "/report") {
      reports.push(`${asked.searchParams.get("page")} ${asked.searchParams.get("lens")}`);
      res.end("");
      return;
    }
    const port = (req.headers.host ?? "").split(":")[1];
    if (path === "/login-opener") {
      // A sign-in page with a link that opens a page of the site's other name, keeping the opener.
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(`<title>Sign in</title><form method="post" action="/session">
        <label>Email <input name="email" type="email" autocomplete="username"></label>
        <label>Password <input name="password" type="password" autocomplete="current-password"></label>
        <button>Sign in</button></form><a id="open" href="http://localhost:${port}/sandbox-host" target="_blank" rel="opener">Open</a>`);
      return;
    }
    if (path === "/sandbox-host") {
      // A frame of the filled page's origin, sandboxed so its origin is opaque.
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(
        `<title>Sandbox host</title><iframe sandbox="allow-scripts" src="http://127.0.0.1:${port}/inner-button"></iframe>`,
      );
      return;
    }
    if (path === "/outer") {
      // The same server under its other name: a second origin.
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(`<title>Outer</title><iframe title="sign in" src="http://localhost:${port}/login-framed"></iframe>`);
      return;
    }
    const page = pages[path];
    res.setHeader("content-type", `${page?.[0] ?? "text/html"}; charset=utf-8`);
    res.setHeader("content-security-policy", "script-src 'self'; object-src 'none'");
    res.end(page?.[1] ?? "<title>404</title>");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}`, posted, reports, close: () => new Promise((r) => server.close(() => r())) };
}

describe.skipIf(reason !== undefined)(
  reason ? `browser_evaluate_page on real Chrome (skipped: ${reason})` : "browser_evaluate_page on real Chrome",
  () => {
    it("sees the page's globals and calls its functions, in a frame too, where browser_evaluate sees none", async () => {
      const web = await site();
      onTestFinished(() => web.close());
      const client = await start("scripts");
      const opened = await call(client, "browser_navigate", { url: `${web.url}/` });
      expect(opened.error, opened.text).toBe(false);

      const isolated = await call(client, "browser_evaluate", { function: "() => typeof window.appState" });
      expect(isolated.text).toContain('"undefined"');
      const read = await call(client, "browser_evaluate_page", { function: "() => window.appState.n" });
      expect(read.error, read.text).toBe(false);
      expect(read.text).toMatch(/### Result\n42\b/);

      const snapshot = await call(client, "browser_snapshot");
      const ref = /"In frame"[^\n]*\[ref=((?:f\d+)?e\d+)\]/.exec(snapshot.text)?.[1];
      expect(ref, snapshot.text).toMatch(/^f\d+e\d+$/);
      const inFrame = await call(client, "browser_evaluate_page", {
        function: "(el) => el.textContent + ' / ' + window.inner",
        target: ref,
        element: "In frame button",
      });
      expect(inFrame.text).toContain('"In frame / frame-global"');

      const missing = await call(client, "browser_evaluate_page", { function: "(el) => el.id", target: "e9999" });
      expect(missing.error).toBe(true);
      expect(missing.text).toMatch(/e9999/);
      const thrown = await call(client, "browser_evaluate_page", { function: "() => { throw new Error('boom') }" });
      expect(thrown.error).toBe(true);
      expect(thrown.text).toContain("boom");

      // A value the function puts in a session cookie reads masked, like any tool's.
      const cookie = await call(client, "browser_evaluate_page", {
        function:
          "() => { const v = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('') + 'Zq'; document.cookie = 'session_id=' + v + '; path=/'; return document.cookie }",
      });
      expect(cookie.error, cookie.text).toBe(false);
      expect(cookie.text).toContain("session_id=[masked]");
      expect(cookie.text).not.toMatch(/[0-9a-f]{32}Zq/);

      // The page's own post-back: the call answers, and the page posts and loads the next one.
      const posted = await call(client, "browser_evaluate_page", {
        function: "() => { __doPostBack('save'); return 'sent' }",
      });
      expect(posted.error, posted.text).toBe(false);
      expect(posted.text).toContain('"sent"');
      const loaded = await call(client, "browser_wait_for", { text: "Posted" });
      expect(loaded.error, loaded.text).toBe(false);
      expect(web.posted).toEqual(["__EVENTTARGET=save"]);
    }, 120_000);

    it("is refused on a page browser_login filled, and no result shows a vault value", async () => {
      fakeSecretStore(sb);
      const web = await site();
      onTestFinished(() => web.close());
      addIdentity("vaulted", sb.env);
      await vaultAdd(
        "vaulted",
        "local",
        { urls: [`${web.url}/login`], username: USERNAME, password: PASSWORD },
        { env: sb.env },
      );
      vaultSetSubmit("vaulted", "confirm", { env: sb.env });
      const client = await start("vaulted");
      await call(client, "browser_navigate", { url: `${web.url}/login` });
      const filled = await call(client, "browser_login", { site: "local" });
      expect(filled.error, filled.text).toBe(false);
      const refused = await call(client, "browser_evaluate_page", {
        function: "() => document.querySelector('[type=password]').value",
      });
      expect(refused.error).toBe(true);
      expect(refused.text).toMatch(
        /browser_evaluate_page is refused on this page: it holds values browser_login filled/,
      );
      // Another tab of the same site can reach the filled page (window.opener, a named window):
      // refused there too while the fill stands, for both script tools.
      const opened = await call(client, "browser_tabs", { action: "new", url: `${web.url}/login` });
      expect(opened.error, opened.text).toBe(false);
      for (const tool of ["browser_evaluate_page", "browser_evaluate"]) {
        const near = await call(client, tool, { function: "() => document.title" });
        expect(near.error, near.text).toBe(true);
        expect(near.text).toMatch(new RegExp(`${tool} is refused on this page: another tab of the same site`));
      }
      // A tab of another site is not.
      await call(client, "browser_navigate", { url: "data:text/html,<title>elsewhere</title><p>x</p>" });
      const away = await call(client, "browser_evaluate", { function: "() => document.title" });
      expect(away.error, away.text).toBe(false);
      const leaks = [USERNAME, PASSWORD].filter((v) => refused.text.includes(v) || filled.text.includes(v));
      expect(leaks.length, "vault values in a tool result").toBe(0);
    }, 120_000);

    // Reads the filled password from the opener, reversed: past any redaction of the value itself.
    const THROUGH_OPENER = "() => opener.document.querySelector('[type=password]').value.split('').reverse().join('')";
    const REVERSED = [...PASSWORD].reverse().join("");

    it("is refused in an about:blank popup the filled page opened, and an in-page anchor keeps the page held", async () => {
      fakeSecretStore(sb);
      const web = await site();
      onTestFinished(() => web.close());
      addIdentity("popup", sb.env);
      await vaultAdd(
        "popup",
        "local",
        { urls: [`${web.url}/login-popup`], username: USERNAME, password: PASSWORD },
        { env: sb.env },
      );
      vaultSetSubmit("popup", "confirm", { env: sb.env });
      const client = await start("popup");
      await call(client, "browser_navigate", { url: `${web.url}/login-popup` });
      const filled = await call(client, "browser_login", { site: "local" });
      expect(filled.error, filled.text).toBe(false);
      // A same-document navigation leaves the filled field where it was.
      const anchor = await call(client, "browser_click", { target: 'a[href="#bottom"]' });
      expect(anchor.error, anchor.text).toBe(false);
      const after = await call(client, "browser_evaluate", { function: "() => location.hash" });
      expect(after.error, after.text).toBe(true);
      expect(after.text).toMatch(/is refused on this page: it holds values browser_login filled/);

      const opened = await call(client, "browser_click", { target: "#blank" });
      expect(opened.error, opened.text).toBe(false);
      await selectTab(client, "about:blank");
      for (const tool of ["browser_evaluate", "browser_evaluate_page"]) {
        const read = await call(client, tool, { function: THROUGH_OPENER });
        expect(read.error, read.text).toBe(true);
        expect(read.text).not.toContain(REVERSED);
        expect(read.text).toMatch(/is refused on this page: another tab of the same site/);
      }
    }, 120_000);

    it("never shows a filled value once the page comes back from the back/forward cache, even racing a script", async () => {
      fakeSecretStore(sb);
      const web = await site();
      onTestFinished(() => web.close());
      addIdentity("back", sb.env);
      await vaultAdd(
        "back",
        "local",
        { urls: [`${web.url}/login-bf`], username: USERNAME, password: PASSWORD },
        { env: sb.env },
      );
      vaultSetSubmit("back", "confirm", { env: sb.env });
      const client = await start("back");
      // The value as char codes: no escaping in the result can hide it.
      const READ =
        "() => [...document.querySelector('[type=password]').value].map((c) => c.charCodeAt(0)).join('.') + ' ' + document.title";
      const LEAK = [...PASSWORD].map((c) => c.charCodeAt(0)).join(".");
      const results: string[] = [];
      const titles: string[] = [];
      const fill = async () => {
        await call(client, "browser_navigate", { url: `${web.url}/login-bf` });
        const filled = await call(client, "browser_login", { site: "local" });
        expect(filled.error, filled.text).toBe(false);
        await call(client, "browser_navigate", { url: `${web.url}/blank` });
      };
      // The page goes back by itself a few ms after a call, so the next script may run in the
      // restored document before turno has looked at it.
      for (let i = 0; i < 10; i++) {
        await fill();
        await call(client, "browser_evaluate", {
          function: `() => { setTimeout(() => history.back(), ${3 + i * 6}); return 1; }`,
        });
        for (const tool of ["browser_evaluate", "browser_evaluate_page"])
          results.push((await call(client, tool, { function: READ })).text);
      }
      // The agent goes back and runs a script at the same time.
      for (let i = 0; i < 8; i++) {
        await fill();
        const [, read] = await Promise.all([
          call(client, "browser_navigate_back"),
          call(client, "browser_evaluate", { function: READ }),
        ]);
        results.push(read.text, (await call(client, "browser_evaluate", { function: READ })).text);
        titles.push((await call(client, "browser_tabs", { action: "list" })).text);
      }
      const leaks = results.filter((t) => t.includes(LEAK));
      expect(leaks, "a filled value read back").toEqual([]);
      // The restores did come from the back/forward cache (the page names them in its title).
      expect(titles.some((t) => t.includes("restored"))).toBe(true);
    }, 240_000);

    it("keeps the trace that runs while the filled page comes back from the back/forward cache", async () => {
      fakeSecretStore(sb);
      const web = await site();
      onTestFinished(() => web.close());
      addIdentity("traced", sb.env);
      // browser_close ends the recording only when it closes the whole browser.
      writeIdentitySettings("traced", { record: { traces: true }, sharing: "session" }, sb.env);
      await vaultAdd(
        "traced",
        "local",
        { urls: [`${web.url}/login-bf`], username: USERNAME, password: PASSWORD },
        { env: sb.env },
      );
      vaultSetSubmit("traced", "confirm", { env: sb.env });
      const client = await start("traced");
      await call(client, "browser_navigate", { url: `${web.url}/login-bf` });
      const filled = await call(client, "browser_login", { site: "local" });
      expect(filled.error, filled.text).toBe(false);
      await call(client, "browser_navigate", { url: `${web.url}/blank` });
      // The trace starts again here, and records the filled page coming back.
      await call(client, "browser_snapshot");
      // Chrome may drop the cache entry under load: the trace is kept whether the page comes back
      // from the cache or loads again.
      await call(client, "browser_navigate_back");
      await call(client, "browser_close");
      expect(await waitFor(() => listRecordings("traced", sb.env)[0]?.ended !== undefined, 15_000)).toBe(true);
      const [recording] = listRecordings("traced", sb.env);
      expect(recording?.discarded).toBe(0);
      expect(recording?.traces.length).toBeGreaterThan(0);
    }, 60_000);

    it("empties the filled fields of a page of any shape as it enters the back/forward cache, and holds it again when it comes back", async () => {
      fakeSecretStore(sb);
      const web = await site();
      onTestFinished(() => web.close());
      addIdentity("shapes", sb.env);
      const shapes = ["/login-shadow", "/login-toggle", "/login-loose", "/login-stop"];
      await vaultAdd(
        "shapes",
        "local",
        { urls: shapes.map((p) => `${web.url}${p}`), username: USERNAME, password: PASSWORD },
        { env: sb.env },
      );
      vaultSetSubmit("shapes", "confirm", { env: sb.env });
      const client = await start("shapes");
      // Every text field's value as char codes, open shadow roots included.
      const READ_ALL = `() => { const out = []; const walk = (r) => { for (const el of r.querySelectorAll("*")) {
        if (el.tagName === "INPUT") out.push([...el.value].map((c) => c.charCodeAt(0)).join("."));
        if (el.shadowRoot) walk(el.shadowRoot); } }; walk(document); return out.join("|"); }`;
      const LEAK = [...PASSWORD].map((c) => c.charCodeAt(0)).join(".");
      for (const shape of shapes) {
        await call(client, "browser_navigate", { url: `${web.url}${shape}` });
        const filled = await call(client, "browser_login", { site: "local" });
        expect(filled.error, `${shape}: ${filled.text}`).toBe(false);
        if (shape === "/login-toggle") {
          const shown = await call(client, "browser_click", { target: "#show" });
          expect(shown.error, shown.text).toBe(false);
        }
        await call(client, "browser_navigate", { url: `${web.url}/blank` });
        const back = await call(client, "browser_navigate_back");
        // Chrome may drop the cache entry under load; then the page loads again, holding no
        // value the vault filled, and a script may run there.
        const restored = back.text.includes("restored");
        if (restored) {
          expect(await waitFor(() => web.reports.some((r) => r.startsWith(`${shape} `)), 10_000), shape).toBe(true);
          // The page's own pagehide listener stops ours there: the hold is what protects it.
          if (shape !== "/login-stop")
            expect(
              web.reports.find((r) => r.startsWith(`${shape} `)),
              shape,
            ).toMatch(/ (0\.)*0$/);
        }
        for (const tool of ["browser_evaluate", "browser_evaluate_page"]) {
          const read = await call(client, tool, { function: READ_ALL });
          if (restored) {
            expect(read.error, `${shape} ${tool}`).toBe(true);
            expect(read.text, `${shape} ${tool}`).toMatch(
              /is refused on this page: it holds values browser_login filled/,
            );
          }
          expect(read.text).not.toContain(LEAK);
        }
      }
    }, 120_000);

    it("empties the filled fields of a page that cannot enter the back/forward cache, so going back restores none", async () => {
      fakeSecretStore(sb);
      const web = await site();
      onTestFinished(() => web.close());
      addIdentity("window", sb.env);
      await vaultAdd(
        "window",
        "local",
        { urls: [`${web.url}/login-window`], username: USERNAME, password: PASSWORD },
        { env: sb.env },
      );
      vaultSetSubmit("window", "confirm", { env: sb.env });
      const client = await start("window");
      const READ_ALL = `() => [...document.querySelectorAll("input")].map((el) => [...el.value].map((c) => c.charCodeAt(0)).join(".")).join("|") + " " + document.title`;
      const codes = (v: string) => [...v].map((c) => c.charCodeAt(0)).join(".");
      await call(client, "browser_navigate", { url: `${web.url}/login-window` });
      const filled = await call(client, "browser_login", { site: "local" });
      expect(filled.error, filled.text).toBe(false);
      const opened = await call(client, "browser_click", { target: "#open" });
      expect(opened.error, opened.text).toBe(false);
      await selectTab(client, "Sign in");
      const sent = await call(client, "browser_click", { target: "form button:not([type])" });
      expect(sent.error, sent.text).toBe(false);
      expect(await waitFor(() => web.posted.length > 0, 10_000)).toBe(true);
      // The form was sent with the filled values.
      expect(web.posted[0]).toContain(`email=${encodeURIComponent(USERNAME)}`);
      expect(web.posted[0]).toMatch(/password=[^&]+/);
      const back = await call(client, "browser_navigate_back");
      expect(back.error, back.text).toBe(false);
      const read = await call(client, "browser_evaluate", { function: READ_ALL });
      expect(read.text).not.toContain("restored");
      expect(read.text).not.toContain(codes(USERNAME));
      expect(read.text).not.toContain(codes(PASSWORD));
    }, 60_000);

    it("withholds a script's result, or its error, when the page comes back to a filled document while it runs", async () => {
      fakeSecretStore(sb);
      const web = await site();
      onTestFinished(() => web.close());
      addIdentity("racing", sb.env);
      await vaultAdd(
        "racing",
        "local",
        { urls: [`${web.url}/login-stop`], username: USERNAME, password: PASSWORD },
        { env: sb.env },
      );
      vaultSetSubmit("racing", "confirm", { env: sb.env });
      const client = await start("racing");
      // The page stops the pagehide listener, so the restored document holds the value: only the
      // checks of the guard stand between a script and it.
      const READ = "() => [...document.querySelector('[type=password]').value].map((c) => c.charCodeAt(0)).join('.')";
      const LEAK = [...PASSWORD].map((c) => c.charCodeAt(0)).join(".");
      // A script that fails with the value in its error message.
      const THROW = `() => { throw new Error((${READ})()); }`;
      const results: string[] = [];
      for (let i = 0; i < 6; i++) {
        await call(client, "browser_navigate", { url: `${web.url}/login-stop` });
        const filled = await call(client, "browser_login", { site: "local" });
        expect(filled.error, filled.text).toBe(false);
        await call(client, "browser_navigate", { url: `${web.url}/blank` });
        const [, ...reads] = await Promise.all([
          call(client, "browser_navigate_back"),
          call(client, "browser_evaluate", { function: READ }),
          call(client, "browser_evaluate_page", { function: READ }),
          call(client, "browser_evaluate", { function: READ }),
          call(client, "browser_evaluate", { function: THROW }),
          call(client, "browser_evaluate_page", { function: THROW }),
        ]);
        results.push(...reads.map((r) => r.text));
      }
      expect(results.filter((t) => t.includes(LEAK))).toEqual([]);
    }, 120_000);

    it("lets a script run on a slow page that follows a filled one once that page answers", async () => {
      fakeSecretStore(sb);
      const web = await site();
      onTestFinished(() => web.close());
      addIdentity("slow", sb.env);
      await vaultAdd(
        "slow",
        "local",
        { urls: [`${web.url}/login`], username: USERNAME, password: PASSWORD },
        { env: sb.env },
      );
      vaultSetSubmit("slow", "confirm", { env: sb.env });
      const client = await start("slow");
      await call(client, "browser_navigate", { url: `${web.url}/login` });
      const filled = await call(client, "browser_login", { site: "local" });
      expect(filled.error, filled.text).toBe(false);
      await call(client, "browser_navigate", { url: `${web.url}/busy` });
      const read = await call(client, "browser_evaluate", { function: "() => document.title" });
      expect(read.error, read.text).toBe(false);
      expect(read.text).toContain("Busy");
    }, 60_000);

    it("leaves a checkbox and a radio as they were, so the form sends the same choices after going back", async () => {
      fakeSecretStore(sb);
      const web = await site();
      onTestFinished(() => web.close());
      addIdentity("options", sb.env);
      await vaultAdd(
        "options",
        "local",
        { urls: [`${web.url}/login-options`], username: USERNAME, password: PASSWORD },
        { env: sb.env },
      );
      vaultSetSubmit("options", "confirm", { env: sb.env });
      const client = await start("options");
      await call(client, "browser_navigate", { url: `${web.url}/login-options` });
      const send = async () => {
        const filled = await call(client, "browser_login", { site: "local" });
        expect(filled.error, filled.text).toBe(false);
        const sent = await call(client, "browser_click", { target: "form button" });
        expect(sent.error, sent.text).toBe(false);
        expect(await waitFor(() => web.posted.length > 0, 10_000)).toBe(true);
        return web.posted.splice(0).join("");
      };
      const first = await send();
      // The sign-in failed: back to the form, filled again and sent again.
      const back = await call(client, "browser_navigate_back");
      // Chrome may drop the cache entry under load; the form is then loaded again, and the
      // choices must still be sent.
      if (back.text.includes("restored")) {
        expect(await waitFor(() => web.reports.length > 0, 10_000)).toBe(true);
        expect(web.reports[0]).toMatch(/ 0\.0$/);
      }
      const second = await send();
      for (const body of [first, second]) {
        expect(body).toContain("remember=on");
        expect(body).toContain("kind=a");
        expect(body).toContain(`email=${encodeURIComponent(USERNAME)}`);
      }
    }, 60_000);

    it("reads a sandboxed frame's origin again once the sandbox is lifted and the frame reloads", async () => {
      fakeSecretStore(sb);
      const web = await site();
      onTestFinished(() => web.close());
      addIdentity("sandbox", sb.env);
      await vaultAdd(
        "sandbox",
        "local",
        { urls: [`${web.url}/login-opener`], username: USERNAME, password: PASSWORD },
        { env: sb.env },
      );
      vaultSetSubmit("sandbox", "confirm", { env: sb.env });
      const client = await start("sandbox");
      await call(client, "browser_navigate", { url: `${web.url}/login-opener` });
      const filled = await call(client, "browser_login", { site: "local" });
      expect(filled.error, filled.text).toBe(false);
      const opened = await call(client, "browser_click", { target: "#open" });
      expect(opened.error, opened.text).toBe(false);
      await selectTab(client, "Sandbox host");
      // Another origin with an opaque frame: nothing here can reach the filled page.
      const first = await call(client, "browser_evaluate", { function: "() => document.title" });
      expect(first.error, first.text).toBe(false);
      // The page lifts the sandbox and reloads the frame at the same URL: now it has the filled
      // origin (the call that does it may itself be withheld, as the tab came near the fill).
      await call(client, "browser_evaluate", {
        function:
          "() => new Promise((r) => { const f = document.querySelector('iframe'); f.sandbox.add('allow-same-origin'); f.onload = () => r(1); f.src = f.src; })",
      });
      const snap = await call(client, "browser_snapshot");
      const ref = /button "Inner" \[ref=([^\]]+)\]/.exec(snap.text)?.[1];
      expect(ref, snap.text).toBeDefined();
      for (const tool of ["browser_evaluate", "browser_evaluate_page"]) {
        const read = await call(client, tool, {
          target: ref,
          function:
            "(el) => el.ownerDocument.defaultView.top.opener.document.querySelector('[type=password]').value.split('').reverse().join('')",
        });
        expect(read.error, read.text).toBe(true);
        expect(read.text).not.toContain([...PASSWORD].reverse().join(""));
        expect(read.text).toMatch(/is refused on this page: another tab of the same site/);
      }
    }, 120_000);

    it("is refused in a page of the filled frame's origin that the frame opened", async () => {
      fakeSecretStore(sb);
      const web = await site();
      onTestFinished(() => web.close());
      const port = new URL(web.url).port;
      addIdentity("framed", sb.env);
      await vaultAdd(
        "framed",
        "local",
        {
          urls: [`${web.url}/outer`, `http://localhost:${port}/login-framed`],
          username: USERNAME,
          password: PASSWORD,
        },
        { env: sb.env },
      );
      vaultSetSubmit("framed", "confirm", { env: sb.env });
      const client = await start("framed");
      await call(client, "browser_navigate", { url: `${web.url}/outer` });
      const filled = await call(client, "browser_login", { site: "local" });
      expect(filled.error, filled.text).toBe(false);
      const snap = await call(client, "browser_snapshot");
      const ref = /button "Help" \[ref=([^\]]+)\]/.exec(snap.text)?.[1];
      expect(ref, snap.text).toBeDefined();
      const opened = await call(client, "browser_click", { target: ref });
      expect(opened.error, opened.text).toBe(false);
      await selectTab(client, "Help page");
      for (const tool of ["browser_evaluate", "browser_evaluate_page"]) {
        const read = await call(client, tool, { function: THROUGH_OPENER });
        expect(read.error, read.text).toBe(true);
        expect(read.text).not.toContain(REVERSED);
        expect(read.text).toMatch(/is refused on this page: another tab of the same site/);
      }
    }, 120_000);
  },
);
