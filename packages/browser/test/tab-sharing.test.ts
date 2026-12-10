import { type Server, createServer } from "node:http";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHost, serve } from "../src/host.js";
import { addIdentity } from "../src/identities.js";
import { SESSION_CAPABILITY, SESSION_ENDED_METHOD, SESSION_META_KEY } from "../src/session.js";
import { writeIdentitySettings } from "../src/settings.js";
import { upstream } from "../src/upstream.js";
import { chromeUnavailable, stopSandboxProcesses } from "./helpers/chrome.js";
import { type Sandbox, sandbox } from "./helpers/sandbox.js";

/**
 * `"sharing": "tabs"` against a real Google Chrome: two agent sessions (two values of
 * `_meta["io.turno/session"]`, as mcpd relays them over one connection) in one browser. This is
 * also the check that upstream's `BrowserBackend` runs one per session on one shared browser
 * context. The host runs in process with a short lock wait; Chrome runs headless on a profile in
 * the sandbox HOME, and cleanup only signals processes whose command line names it.
 *
 * Skipped, with the reason in the suite name, when Chrome is missing or cannot start (or with
 * TURNO_SKIP_CHROME=1).
 */

const reason = chromeUnavailable();

const A = "aaaaaaaa-1111-4111-8111-111111111111";
const B = "bbbbbbbb-2222-4222-8222-222222222222";

let sb: Sandbox;
let web: { url: string; server: Server };
// Set when /b is requested while /slow is still waiting for it: the two navigations ran at once.
let overlapped = false;
let releaseSlow: (() => void) | undefined;
const clients: Client[] = [];
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ["HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME"] as const;

beforeAll(async () => {
  const server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0]!;
    const name = path.slice(1) || "home";
    const body =
      path === "/opener"
        ? `<title>opener</title><a href="/popup" target="_blank">Open popup</a>`
        : `<title>${name}</title><h1>Page ${name}</h1>`;
    const send = () => {
      res.setHeader("content-type", "text/html");
      res.end(body);
    };
    if (path === "/slow") {
      // /slow answers once /b is requested, which only happens if the two navigations run at
      // once; if they ran one after the other, it gives up after 20 seconds and overlapped stays
      // false. No wall-clock bound, so a slow CI runner cannot fail it.
      const timer = setTimeout(send, 20_000);
      releaseSlow = () => {
        clearTimeout(timer);
        releaseSlow = undefined;
        send();
      };
      return;
    }
    if (path === "/b" && releaseSlow) {
      overlapped = true;
      releaseSlow();
    }
    send();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  web = { url: `http://127.0.0.1:${port}`, server };
});

afterAll(async () => {
  await new Promise((resolve) => web.server.close(resolve));
});

beforeEach(() => {
  sb = sandbox();
  // Chrome started in process inherits this process's env (crash reports, upstream's registry of
  // bound browsers): keep all of it in the sandbox.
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

async function start(
  tabLocks: { waitMs?: number; releaseMs?: number } | null = { waitMs: 400, releaseMs: 60_000 },
  maxTabs?: number,
  identity?: string,
): Promise<Client> {
  const config = await upstream().tools.resolveCLIConfigForMCP(
    {
      browser: "chrome",
      userDataDir: join(sb.home, "profile"),
      headless: true,
      outputDir: join(sb.home, "output"),
      // Upstream's 5 s default: a loaded CI runner can take longer for a click that opens a popup.
      timeoutAction: 15_000,
    },
    {},
  );
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await serve(
    createHost({
      config,
      cliOptions: {},
      tuning: { sharing: "tabs", ...(maxTabs !== undefined ? { maxTabs } : {}) },
      ...(tabLocks ? { tabLocks } : {}),
      // A copy: the host can still write its stats after afterEach restores the real HOME.
      ...(identity ? { identity: { id: identity, env: { ...process.env } } } : {}),
    }),
    serverSide,
  );
  const client = new Client({ name: "mcpd-like", version: "0.0.0" });
  await client.connect(clientSide);
  clients.push(client);
  return client;
}

function textOf(res: unknown): string {
  return ((res as { content: { text?: string }[] }).content ?? []).map((c) => c.text ?? "").join("\n");
}

/** A call as mcpd relays it for one client session. */
async function as(
  client: Client,
  session: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ text: string; isError: boolean }> {
  const res = await client.callTool({ name, arguments: args, _meta: { [SESSION_META_KEY]: session } });
  return { text: textOf(res), isError: Boolean(res.isError) };
}

async function ok(client: Client, session: string, name: string, args: Record<string, unknown> = {}): Promise<string> {
  const r = await as(client, session, name, args);
  expect(r.isError, r.text).toBe(false);
  return r.text;
}

describe.skipIf(reason !== undefined)(reason ? `tab sharing (skipped: ${reason})` : "tab sharing", () => {
  it("declares that it wants to hear when a session ends", async () => {
    const client = await start();
    expect(client.getServerCapabilities()?.experimental).toEqual({ [SESSION_CAPABILITY]: {} });
  }, 30_000);

  it("runs two sessions at once, each in its own tab with its own current tab", async () => {
    const client = await start();
    // The first call opens the browser; then both sessions navigate at the same time.
    await ok(client, A, "browser_navigate", { url: `${web.url}/a` });
    overlapped = false;
    const [slow, fast] = await Promise.all([
      ok(client, A, "browser_navigate", { url: `${web.url}/slow` }),
      ok(client, B, "browser_navigate", { url: `${web.url}/b` }),
    ]);
    expect(slow).toContain(`Page URL: ${web.url}/slow`);
    expect(fast).toContain(`Page URL: ${web.url}/b`);
    expect(overlapped).toBe(true);

    const snapA = await ok(client, A, "browser_snapshot");
    const snapB = await ok(client, B, "browser_snapshot");
    expect(snapA).toContain('heading "Page slow"');
    expect(snapB).toContain('heading "Page b"');

    const listA = await ok(client, A, "browser_tabs", { action: "list" });
    expect(listA).toMatch(/- 0: \(current\) \[slow\]/);
    expect(listA).toMatch(/- 1: \[b\].*\(in use by session bbbbbbbb\)/);
    const listB = await ok(client, B, "browser_tabs", { action: "list" });
    expect(listB).toMatch(/- 0: \[slow\].*\(in use by session aaaaaaaa\)/);
    expect(listB).toMatch(/- 1: \(current\) \[b\]/);
  }, 60_000);

  it("refuses another session's tab after the wait, naming the holder, until that session ends", async () => {
    const client = await start();
    await ok(client, A, "browser_navigate", { url: `${web.url}/a` });
    await ok(client, B, "browser_navigate", { url: `${web.url}/b` });

    const refused = await as(client, B, "browser_tabs", { action: "select", index: 0 });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain(`tab 0 (${web.url}/a) is in use by another agent session`);
    expect(refused.text).toContain("session aaaaaaaa (last call browser_navigate");
    expect(refused.text).toContain('browser_tabs with action "new"');
    // A was not disturbed, and B still works in its own tab.
    expect(await ok(client, A, "browser_snapshot")).toContain('heading "Page a"');
    expect(await ok(client, B, "browser_snapshot")).toContain('heading "Page b"');

    // mcpd says A ended: its tab is free for B.
    await client.notification({ method: SESSION_ENDED_METHOD, params: { session: A } } as never);
    await new Promise((r) => setTimeout(r, 100));
    const taken = await ok(client, B, "browser_tabs", { action: "select", index: 0 });
    expect(taken).toMatch(/- 0: \(current\) \[a\]/);
    expect(await ok(client, B, "browser_snapshot")).toContain('heading "Page a"');
  }, 60_000);

  it("starts a new session in a new tab, never in one an ended session left", async () => {
    const client = await start();
    await ok(client, A, "browser_navigate", { url: `${web.url}/a` });
    await client.notification({ method: SESSION_ENDED_METHOD, params: { session: A } } as never);
    await new Promise((r) => setTimeout(r, 100));
    // B's first call: A's page (a form half filled in, say) is not where B starts.
    const list = await ok(client, B, "browser_tabs", { action: "list" });
    expect(list).toMatch(/- 0: \[a\]/);
    expect(list).toMatch(/- 1: \(current\)/);
    expect(await ok(client, B, "browser_snapshot")).not.toContain("Page a");
    // The tab stays open and free: B can still pick it on purpose.
    expect(await ok(client, B, "browser_tabs", { action: "select", index: 0 })).toMatch(/- 0: \(current\) \[a\]/);
  }, 60_000);

  it("starts a session whose tabs lapsed in its own tab again, and a new one apart", async () => {
    const client = await start({ waitMs: 400, releaseMs: 300 });
    await ok(client, A, "browser_navigate", { url: `${web.url}/a` });
    await new Promise((r) => setTimeout(r, 500));
    // A lapsed and holds nothing: B starts in a tab of its own all the same.
    expect(await ok(client, B, "browser_navigate", { url: `${web.url}/b` })).toContain(`${web.url}/b`);
    expect(await ok(client, A, "browser_snapshot")).toContain('heading "Page a"');
    const list = await ok(client, B, "browser_tabs", { action: "list" });
    expect(list).toMatch(/- 0: \[a\]/);
    expect(list).toMatch(/- 1: \(current\) \[b\]/);
  }, 60_000);

  it('closes the tabs of a session that ended with tabLocks.ended "close"', async () => {
    addIdentity("tidy", process.env);
    writeIdentitySettings("tidy", { sharing: "tabs", tabLocks: { ended: "close" } }, process.env);
    const client = await start(null, undefined, "tidy");
    await ok(client, A, "browser_navigate", { url: `${web.url}/a` });
    await ok(client, A, "browser_tabs", { action: "new", url: `${web.url}/a2` });
    await ok(client, B, "browser_navigate", { url: `${web.url}/b` });
    await client.notification({ method: SESSION_ENDED_METHOD, params: { session: A } } as never);
    await new Promise((r) => setTimeout(r, 300));
    const list = await ok(client, B, "browser_tabs", { action: "list" });
    expect(list).toMatch(/- 0: \(current\) \[b\]/);
    expect(list).not.toContain("[a]");
    expect(list).not.toContain("[a2]");
  }, 60_000);

  it('closes the tabs of a session that went idle before it ended, with tabLocks.ended "close"', async () => {
    addIdentity("idle", process.env);
    writeIdentitySettings("idle", { sharing: "tabs", tabLocks: { ended: "close", release: "500ms" } }, process.env);
    const client = await start(null, undefined, "idle");
    await ok(client, A, "browser_navigate", { url: `${web.url}/a` });
    // A goes idle past its release, and B's call lets go of A's tab before A ends.
    await new Promise((r) => setTimeout(r, 900));
    await ok(client, B, "browser_navigate", { url: `${web.url}/b` });
    await client.notification({ method: SESSION_ENDED_METHOD, params: { session: A } } as never);
    let list = "";
    for (let i = 0; i < 40; i++) {
      list = await ok(client, B, "browser_tabs", { action: "list" });
      if (!list.includes("[a]")) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(list).not.toContain("[a]");
    expect(list).toMatch(/\(current\) \[b\]/);
  }, 60_000);

  it("answers another session's calls while an ended session's tabs close, with tabLocks.ended \"close\"", async () => {
    addIdentity("closing", process.env);
    writeIdentitySettings("closing", { sharing: "tabs", tabLocks: { ended: "close" } }, process.env);
    const client = await start(null, undefined, "closing");
    await ok(client, B, "browser_navigate", { url: `${web.url}/b` });
    await ok(client, A, "browser_navigate", { url: `${web.url}/a` });
    for (let i = 0; i < 6; i++) await ok(client, A, "browser_tabs", { action: "new", url: `${web.url}/a${i}` });
    // B lists the tabs while A's seven close: none of its calls meets a tab half closed.
    await client.notification({ method: SESSION_ENDED_METHOD, params: { session: A } } as never);
    const lists = await Promise.all([1, 2, 3].map(() => ok(client, B, "browser_tabs", { action: "list" })));
    for (const list of lists) expect(list).not.toContain("[a");
  }, 60_000);

  it('answers the calls another session made before a session ended, with tabLocks.ended "close"', async () => {
    addIdentity("inflight", process.env);
    writeIdentitySettings("inflight", { sharing: "tabs", tabLocks: { ended: "close" } }, process.env);
    const client = await start(null, undefined, "inflight");
    await ok(client, B, "browser_navigate", { url: `${web.url}/b` });
    // The end lands a few milliseconds after B's calls began: they are reading the tabs when A's start to close.
    for (const [i, delay] of [1, 3, 8].entries()) {
      const ending = `${A.slice(0, -1)}${i}`;
      await ok(client, ending, "browser_navigate", { url: `${web.url}/a` });
      for (let k = 0; k < 6; k++) await ok(client, ending, "browser_tabs", { action: "new", url: `${web.url}/a${k}` });
      const calls = [
        as(client, B, "browser_tabs", { action: "list" }),
        as(client, B, "browser_tabs", { action: "list" }),
        as(client, B, "browser_evaluate", { function: "() => document.title" }),
      ];
      await new Promise((r) => setTimeout(r, delay));
      await client.notification({ method: SESSION_ENDED_METHOD, params: { session: ending } } as never);
      for (const r of await Promise.all(calls)) expect(r.isError, `${delay} ms: ${r.text}`).toBe(false);
    }
  }, 90_000);

  it("takes the lock wait and the idle release from the identity's identity.json", async () => {
    addIdentity("locks", process.env);
    writeIdentitySettings("locks", { sharing: "tabs", tabLocks: { wait: "300ms", release: "2m" } }, process.env);
    const client = await start(null, undefined, "locks");
    await ok(client, A, "browser_navigate", { url: `${web.url}/a` });
    await ok(client, B, "browser_navigate", { url: `${web.url}/b` });
    const t0 = Date.now();
    const refused = await as(client, B, "browser_tabs", { action: "select", index: 0 });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("waited 0.3 seconds for it");
    expect(refused.text).toContain("after 120 seconds without a call");
    // Well under the default 10 second wait, so it shows the identity's 0.3 seconds were used.
    expect(Date.now() - t0).toBeLessThan(9_000);
  }, 60_000);

  it("gives a popup to the session whose page opened it", async () => {
    const client = await start();
    await ok(client, A, "browser_navigate", { url: `${web.url}/opener` });
    await ok(client, B, "browser_navigate", { url: `${web.url}/b` });
    await ok(client, A, "browser_click", { target: "a", element: "Open popup link" });
    const list = await ok(client, B, "browser_tabs", { action: "list" });
    const popupLine = list.split("\n").find((l) => l.includes("[popup]"));
    expect(popupLine, list).toContain("(in use by session aaaaaaaa)");
  }, 60_000);

  it("closes only the calling session's tabs on browser_close; the browser stays for the other", async () => {
    const client = await start();
    await ok(client, A, "browser_navigate", { url: `${web.url}/a` });
    await ok(client, B, "browser_navigate", { url: `${web.url}/b` });
    await ok(client, A, "browser_tabs", { action: "new", url: `${web.url}/a2` });
    const closed = await ok(client, A, "browser_close");
    expect(closed).toContain("Closed 2 tabs of this session. The browser stays open");
    const list = await ok(client, B, "browser_tabs", { action: "list" });
    expect(list).toMatch(/- 0: \(current\) \[b\]/);
    expect(list).not.toContain("[a]");
    // A comes back with a fresh tab of its own.
    expect(await ok(client, A, "browser_navigate", { url: `${web.url}/again` })).toContain(`${web.url}/again`);
    expect(await ok(client, B, "browser_snapshot")).toContain('heading "Page b"');
  }, 60_000);

  it("caps open tabs per session: one session's new tabs never close another's", async () => {
    const client = await start(undefined, 2);
    await ok(client, B, "browser_navigate", { url: `${web.url}/b` });
    await ok(client, A, "browser_navigate", { url: `${web.url}/a1` });
    await ok(client, A, "browser_tabs", { action: "new", url: `${web.url}/a2` });
    const third = await ok(client, A, "browser_tabs", { action: "new", url: `${web.url}/a3` });
    expect(third).toContain("closed the least recently used tab");
    const list = await ok(client, B, "browser_tabs", { action: "list" });
    expect(list).toContain("[b]");
    expect(list).not.toContain("[a1]");
    expect(list).toContain("[a2]");
    expect(list).toContain("[a3]");
  }, 60_000);
});
