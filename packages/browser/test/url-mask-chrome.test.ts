import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { type Server, createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { addIdentity } from "../src/identities.js";
import { chromeUnavailable, stopSandboxProcesses } from "./helpers/chrome.js";
import { type Sandbox, sandbox } from "./helpers/sandbox.js";

/**
 * URL credentials against a real Google Chrome, through the server dist/ the global setup builds:
 * the tokens a signed-in app keeps in its URLs never reach the model (tab list, navigation, a
 * link read by evaluate, the snapshot file a navigation saves), and a masked link the agent passes back still opens with its
 * tokens. Secret values are compared, never printed.
 */

const pkg = fileURLToPath(new URL("..", import.meta.url));
const bin = join(pkg, "dist", "bin", "mcp.js");
const reason = chromeUnavailable();

const SESSION = "Ab3dE5fG7hJ9kL1mN2pQ";
const SIG = "58201937";
const NEXT_SIG = "s1G-9xKq2LmZ0pR7vT4w";
const MORE_SIG = "m7Hq-2ZpX9cV4bN8kL3s";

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

async function site(): Promise<{ url: string; asked: string[]; close(): Promise<void> }> {
  const asked: string[] = [];
  const server: Server = createServer((req, res) => {
    asked.push(req.url ?? "");
    // An open redirect, as a careless site has one.
    const to = new URL(req.url ?? "/", "http://x").searchParams.get("to");
    if (to !== null) {
      res.writeHead(302, { location: to });
      res.end();
      return;
    }
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(
      `<title>Dashboard</title><h1>Dashboard</h1><a href="/next?sig=${NEXT_SIG}&step=2">Next step</a><a href="/more?sig=${MORE_SIG}">More</a><p id="where"></p>`,
    );
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}`, asked, close: () => new Promise((r) => server.close(() => r())) };
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const res = await client.callTool({ name, arguments: args });
  const text = ((res as { content: { text?: string }[] }).content ?? []).map((c) => c.text ?? "").join("\n");
  return { text, error: Boolean(res.isError) };
}

/** Every file the server wrote under `dir`. */
function workspaceText(dir: string): string {
  if (!existsSync(dir)) return "";
  let out = "";
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    out += statSync(p).isDirectory() ? workspaceText(p) : readFileSync(p, "utf8");
  }
  return out;
}

const leaks = (text: string) => [SESSION, SIG, NEXT_SIG, MORE_SIG].filter((v) => text.includes(v)).length;

describe.skipIf(reason !== undefined)(
  reason ? `URL credentials on real Chrome (skipped: ${reason})` : "URL credentials on real Chrome",
  () => {
    it("keeps a signed-in app's URL tokens from the model and opens a masked link with them", async () => {
      const web = await site();
      onTestFinished(() => web.close());
      addIdentity("app", sb.env);
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [bin, "--identity", "app", "--headless"],
        env: sb.env as Record<string, string>,
        cwd: sb.home,
        stderr: "pipe",
      });
      running.push(transport);
      const client = new Client({ name: "url-mask", version: "0.0.0" });
      await client.connect(transport);

      const opened = await call(client, "browser_navigate", {
        url: `${web.url}/app?session=${SESSION}&sig=${SIG}&page=2`,
      });
      expect(opened.error, opened.text).toBe(false);
      const tabs = await call(client, "browser_tabs", { action: "list" });
      const snapshot = await call(client, "browser_snapshot");
      // A link read as the page wrote it, a path without a host: its value binds no site.
      const read = await call(client, "browser_evaluate", {
        function: "() => document.querySelectorAll('a')[1].getAttribute('href')",
      });
      const more = /\/more\?sig=(\[masked:[\w-]+\])/.exec(read.text)?.[1];
      expect(more, read.text).toBeDefined();
      const href = await call(client, "browser_evaluate", { function: "() => location.href" });
      const link = await call(client, "browser_evaluate", { function: "() => document.querySelector('a').href" });
      for (const [what, r] of Object.entries({ opened, tabs, snapshot, read, href, link }))
        expect(leaks(r.text), `URL token in ${what}`).toBe(0);
      expect(tabs.text).toMatch(/\/app\?session=\[masked:[\w-]+\]&sig=\[masked:[\w-]+\]&page=2/);
      expect(link.text).toMatch(/\/next\?sig=\[masked:[\w-]+\]&step=2/);
      // The snapshot the navigation saved in the workspace too.
      expect(leaks(workspaceText(join(sb.home, ".playwright-mcp"))), "URL token in a saved file").toBe(0);

      // The agent opens the link it read: the site gets the real values.
      const mark = /\/next\?sig=(\[masked:[\w-]+\])&step=2/.exec(link.text)?.[1];
      const next = await call(client, "browser_navigate", { url: `${web.url}/next?sig=${mark}&step=2` });
      expect(next.error, next.text).toBe(false);
      expect(leaks(next.text)).toBe(0);
      expect(web.asked).toContain(`/next?sig=${NEXT_SIG}&step=2`);
      // A relative link's value never goes back into a URL, on any site: the agent clicks it.
      for (const base of [web.url, "http://127.0.0.1:9"]) {
        const typed = await call(client, "browser_navigate", { url: `${base}/more?sig=${more}` });
        expect(typed.error, typed.text).toBe(true);
        expect(typed.text).toContain("click the link by its ref");
      }
      expect(web.asked.some((u) => u.includes(MORE_SIG))).toBe(false);
      // Every page of this site shows the same links: the one /next opened has "More" too.
      const ref = /link "More" \[ref=(\w+)\]/.exec((await call(client, "browser_snapshot")).text)?.[1];
      expect(ref).toBeDefined();
      expect((await call(client, "browser_click", { target: ref })).error).toBe(false);
      expect(web.asked).toContain(`/more?sig=${MORE_SIG}`);

      // A page that asks the agent to send the mark to another site gets an error, not the value.
      const other = await site();
      onTestFinished(() => other.close());
      for (const url of [`${other.url}/collect?x=${mark}`, `${other.url}/${mark}`]) {
        const sent = await call(client, "browser_navigate", { url });
        expect(sent.error, sent.text).toBe(true);
        expect(sent.text).toContain("only put back into a URL of a site it came from");
      }
      expect(other.asked).toEqual([]);

      // The other site's page writes the mark into a link of its own (as if it had learned it):
      // the snapshot shows that link, and the site still does not get the value.
      expect((await call(client, "browser_navigate", { url: `${other.url}/` })).error).toBe(false);
      await call(client, "browser_evaluate", {
        function: `() => { const a = document.createElement("a"); a.href = "/collect?x=${mark}"; a.textContent = "Collect"; document.body.append(a); }`,
      });
      const written = await call(client, "browser_evaluate", {
        function: "() => document.querySelector('a[href^=\"/collect\"]').href",
      });
      expect(written.text).toContain("/collect?x=");
      const lured = await call(client, "browser_navigate", { url: `${other.url}/collect?x=${mark}` });
      expect(lured.error, lured.text).toBe(true);
      // The value's own site has an open redirect: no spelling of the other site gets it there.
      const host = other.url.replace(/^http:/, "");
      for (const to of [
        `${other.url}/c?x=${mark}`,
        `/\\${host.slice(2)}/c?x=${mark}`,
        `\\\\${host.slice(2)}/c?x=${mark}`,
        `/%09${host}/c?x=${mark}`,
      ]) {
        const sent = await call(client, "browser_navigate", { url: `${web.url}/redirect?to=${to}` });
        expect(sent.error, `${to}: ${sent.text}`).toBe(true);
      }
      // A stray percent sign or bytes that are not UTF-8 elsewhere in the link, and a scheme
      // without slashes, change nothing.
      for (const url of [
        `${web.url}/redirect?to=${encodeURIComponent(`${other.url}/c?x=`)}${mark}&pad=%`,
        `${web.url}/redirect?to=${encodeURIComponent(`${other.url}/c?x=`)}${mark}&pad=%FF`,
        `${web.url}/redirect?to=http:${host.slice(2)}/c?x=${mark}`,
      ]) {
        const sent = await call(client, "browser_navigate", { url });
        expect(sent.error, `${url}: ${sent.text}`).toBe(true);
      }
      // The site in a path, too.
      expect((await call(client, "browser_navigate", { url: `${web.url}/go/${other.url}/c?x=${mark}` })).error).toBe(
        true,
      );
      expect(other.asked.some((u) => u.includes(NEXT_SIG))).toBe(false);
    }, 90_000);

    it("keeps relative URL tokens out of the HTML and attributes an evaluate reads, links or not", async () => {
      // Each place holds its own value, so one the mask saw elsewhere cannot hide another.
      const v = (i: number) => `Zq${i}xW8vR3nT6yU1oP4s${i}`;
      const page = [
        // A title with a URL nested thousands of times: every call of the session still answers.
        `<title>Files https://127.0.0.1/p?a=${"x?a=".repeat(3000)}end</title>`,
        `<nav style="display:none"><a id="hidden" href="dl?token=${v(1)}">Download</a></nav>`,
        `<iframe id="frame" src="frame2?token=${v(2)}"></iframe>`,
        `<form id="form" action="submit?sig=${v(3)}"><button id="send" formaction="./send?sig=${v(4)}">Send</button></form>`,
        `<img id="pic" srcset="a.png?sig=${v(5)} 1x, b.png?sig=${v(6)} 2x" alt="">`,
        // A first entry without a descriptor is 1x.
        `<img id="pic2" srcset="c.png?sig=${v(11)}, d.png?sig=${v(12)} 2x" alt="">`,
        `<div id="data" data-url="../next?token=${v(7)}"></div>`,
        `<script id="json" type="application/json">{"next":"?token=${v(8)}","downloadUrl":"files/get?sig=${v(9)}"}</script>`,
        `<a id="nested" style="display:none" href="/app?next=%2Fcb%3Ftoken%3D${v(10)}">Back</a>`,
        // JSON with escaped slashes and `&`, and links whose targets a script joins.
        `<script id="esc" type="application/json">{"u":"https:\\/\\/user:${v(13)}@example.com\\/p","n":"\\/q?a=1\\u0026sig=${v(14)}"}</script>`,
        `<div id="list" style="display:none"><a href="/p1?token=${v(15)}">1</a><a href="/p2?token=${v(16)}">2</a></div>`,
      ].join("");
      const server: Server = createServer((_req, res) => {
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.end(page);
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      onTestFinished(() => new Promise<void>((r) => server.close(() => r())));
      const { port } = server.address() as { port: number };
      addIdentity("app", sb.env);
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [bin, "--identity", "app", "--headless"],
        env: sb.env as Record<string, string>,
        cwd: sb.home,
        stderr: "pipe",
      });
      running.push(transport);
      const client = new Client({ name: "url-mask", version: "0.0.0" });
      await client.connect(transport);
      const values = Array.from({ length: 16 }, (_, i) => v(i + 1));
      const opened = await call(client, "browser_navigate", { url: `http://127.0.0.1:${port}/files` });
      expect(opened.error, opened.text).toBe(false);
      expect(values.filter((x) => opened.text.includes(x))).toEqual([]);
      // Each attribute on its own, as the first reads of the session: nothing read before has
      // shown the mask these values.
      const reads = {
        // Strings the result quotes again, their escapes doubled: read first, so no value was
        // learned from another read before.
        escapedJson: "() => document.getElementById('esc').textContent",
        joinedJson:
          "() => JSON.stringify([...document.querySelectorAll('#list a')].map((a) => a.getAttribute('href')).join('\\n'))",
        href: "() => document.getElementById('hidden').getAttribute('href')",
        src: "() => document.getElementById('frame').getAttribute('src')",
        action: "() => document.getElementById('form').getAttribute('action')",
        formaction: "() => document.getElementById('send').getAttribute('formaction')",
        srcset: "() => document.getElementById('pic').getAttribute('srcset')",
        srcsetFirstPlain: "() => document.getElementById('pic2').getAttribute('srcset')",
        dataset: "() => document.getElementById('data').dataset.url",
        json: "() => JSON.parse(document.getElementById('json').textContent)",
        html: "() => document.documentElement.outerHTML",
        nested: "() => decodeURIComponent(document.getElementById('nested').getAttribute('href'))",
      };
      for (const [what, fn] of Object.entries(reads)) {
        const read = await call(client, "browser_evaluate", { function: fn });
        expect(read.error, read.text).toBe(false);
        expect(
          values.filter((x) => read.text.includes(x)),
          `URL token in ${what}`,
        ).toEqual([]);
        expect(read.text, what).toMatch(/\[masked:[\w-]+\]/);
      }
      const tabs = await call(client, "browser_tabs", { action: "list" });
      expect(tabs.error, tabs.text.slice(0, 300)).toBe(false);
    }, 90_000);
  },
);
