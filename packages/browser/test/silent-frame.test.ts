import { type Server, createServer } from "node:http";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { type Browser, chromium } from "patchright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { settleAfter } from "../src/action-wait.js";
import { boundSnapshots, silentFrames } from "../src/frame-answer.js";
import { createHost, serve } from "../src/host.js";
import { chromeEnv } from "../src/settings.js";
import { upstream } from "../src/upstream.js";
import { chromeUnavailable, stopSandboxProcesses } from "./helpers/chrome.js";
import { type Sandbox, sandbox } from "./helpers/sandbox.js";

/**
 * A page with a cross-site iframe whose script loops forever. Chrome runs that iframe in its own
 * process, so the page around it keeps working, but the frame never answers a script again: a
 * snapshot that reads every frame, the read of the page's fields, and the wait after an action
 * waited with it (the snapshot for Playwright's 30 seconds, the fields for good). The page is
 * served on 127.0.0.1 and the iframe on localhost, which Chrome counts as another site.
 *
 * Skipped, with the reason in the suite name, when Chrome is missing or cannot start (or with
 * TURNO_SKIP_CHROME=1).
 */

const reason = chromeUnavailable();

let web: { url: string; frame: string; server: Server };

beforeAll(async () => {
  const server = createServer((req, res) => {
    res.setHeader("content-type", "text/html");
    if (req.url === "/price") {
      res.end("42");
      return;
    }
    if (req.url === "/spin") {
      res.end(`<p>ad</p><script>setTimeout(() => { for (;;) {} }, 200)</script>`);
      return;
    }
    const { port } = server.address() as { port: number };
    res.end(
      `<title>quote</title><button id="go" onclick="fetch('/price').then(() => { document.getElementById('out').textContent = 'done'; })">Quote</button><p id="out"></p>` +
        `<input type="password" value="hunter2" aria-label="Password">` +
        `<iframe src="http://localhost:${port}/spin"></iframe>`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  web = { url: `http://127.0.0.1:${port}/`, frame: `http://localhost:${port}/spin`, server };
});

afterAll(async () => {
  web.server.closeAllConnections();
  await new Promise((resolve) => web.server.close(resolve));
});

/** Waits until the iframe's script has started its loop (it starts 200 ms after load). */
async function spinning(page: import("patchright-core").Page): Promise<void> {
  await page.waitForTimeout(600);
}

describe.skipIf(reason)(`a frame that never answers, on a real page${reason ? ` (skipped: ${reason})` : ""}`, () => {
  let home: Sandbox;
  let browser: Browser;
  const kept: Record<string, string | undefined> = {};
  beforeAll(async () => {
    home = sandbox();
    // Playwright keeps a registry of the browsers it launched under this process's HOME.
    for (const k of ["HOME", "XDG_CACHE_HOME"]) kept[k] = process.env[k];
    process.env.HOME = home.home;
    process.env.XDG_CACHE_HOME = join(home.home, ".cache");
    browser = await chromium.launch({ channel: "chrome", headless: true, env: chromeEnv(home.env) });
  });
  afterAll(async () => {
    await browser?.close();
    for (const [k, v] of Object.entries(kept)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    home?.cleanup();
  });

  it("is found silent within a second, and a bounded snapshot leaves it out instead of waiting 30 s", async () => {
    const page = await browser.newPage();
    await page.goto(web.url);
    await spinning(page);
    const silent = await silentFrames(page);
    expect(silent.map((f) => f.url())).toEqual([web.frame]);
    const heard: string[] = [];
    boundSnapshots(page, (frames) => heard.push(...frames.map((f) => f.url())));
    const started = performance.now();
    const snapshot = await page.ariaSnapshot({ mode: "ai" });
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(snapshot).toContain('button "Quote"');
    expect(heard).toContain(web.frame);
    await page.close();
  }, 30_000);

  it("does not hold the wait after an action that sent a request until its ceiling", async () => {
    const page = await browser.newPage();
    await page.goto(web.url);
    await spinning(page);
    const started = performance.now();
    await settleAfter(page, () => page.click("#go"));
    const took = performance.now() - started;
    expect(await page.textContent("#out")).toBe("done");
    // Without the probe the silent frame held the wait to its ceiling: with a request, `settle`,
    // up to 5 s for it and `settle` again (about 6 s).
    expect(took).toBeLessThan(3_000);
    await page.close();
  }, 30_000);
});

describe.skipIf(reason)(`the MCP server on such a page${reason ? ` (skipped: ${reason})` : ""}`, () => {
  let sb: Sandbox;
  const clients: Client[] = [];
  const saved: Record<string, string | undefined> = {};
  const ENV_KEYS = ["HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME"] as const;

  beforeEach(() => {
    sb = sandbox();
    for (const k of ENV_KEYS) saved[k] = process.env[k];
    process.env.HOME = sb.home;
    process.env.XDG_CONFIG_HOME = join(sb.home, ".config");
    process.env.XDG_CACHE_HOME = join(sb.home, ".cache");
    process.env.XDG_DATA_HOME = join(sb.home, ".local", "share");
    process.env.XDG_STATE_HOME = join(sb.home, ".local", "state");
  });

  afterEach(async () => {
    for (const c of clients.splice(0)) await c.close().catch(() => {});
    await stopSandboxProcesses(sb.home);
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    sb.cleanup();
  });

  async function start(): Promise<Client> {
    const config = await upstream().tools.resolveCLIConfigForMCP(
      { browser: "chrome", userDataDir: join(sb.home, "profile"), headless: true, outputDir: join(sb.home, "output") },
      {},
    );
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await serve(createHost({ config, cliOptions: {} }), serverSide);
    const client = new Client({ name: "agent", version: "0.0.0" });
    await client.connect(clientSide);
    clients.push(client);
    return client;
  }

  async function timed(client: Client, name: string, args: Record<string, unknown> = {}) {
    const started = performance.now();
    const res = (await client.callTool({ name, arguments: args }, undefined, { timeout: 60_000 })) as {
      isError?: boolean;
      content: { type: string; text?: string }[];
    };
    return {
      ms: performance.now() - started,
      error: !!res.isError,
      text: res.content.map((c) => c.text ?? "").join("\n"),
    };
  }

  it("answers snapshot, click and evaluate in seconds, masks the password, and names the frame", async () => {
    const client = await start();
    expect((await timed(client, "browser_navigate", { url: web.url })).error).toBe(false);
    await new Promise((r) => setTimeout(r, 600));
    const snap = await timed(client, "browser_snapshot");
    expect(snap.error).toBe(false);
    expect(snap.ms).toBeLessThan(10_000);
    expect(snap.text).toContain("### Frames");
    expect(snap.text).toContain("did not answer within 1 s");
    expect(snap.text).toContain(web.frame);
    expect(snap.text).not.toContain("hunter2");
    const click = await timed(client, "browser_click", { target: "#go", element: "Quote" });
    expect(click.error).toBe(false);
    expect(click.ms).toBeLessThan(10_000);
    const read = await timed(client, "browser_evaluate", {
      function: "() => document.getElementById('out').textContent",
    });
    expect(read.error).toBe(false);
    expect(read.ms).toBeLessThan(10_000);
    expect(read.text).toContain("done");
  }, 90_000);
});
