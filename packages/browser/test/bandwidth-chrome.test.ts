import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { type Server, createServer } from "node:http";
import type { Socket } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addIdentity } from "../src/identities.js";
import { chromeUnavailable, stopSandboxProcesses, waitFor } from "./helpers/chrome.js";
import { type Sandbox, sandbox } from "./helpers/sandbox.js";

/**
 * The bandwidth log against a real Chrome: a page on 127.0.0.1 fetches a file from localhost
 * twice, and `turno-browser bandwidth` reports each host with the bytes it sent, the file once.
 */

const pkg = fileURLToPath(new URL("..", import.meta.url));
const mcp = join(pkg, "dist", "bin", "mcp.js");
const cli = join(pkg, "dist", "cli", "main.js");
const reason = chromeUnavailable();

const servers: Server[] = [];
const sockets = new Set<Socket>();
const running: StdioClientTransport[] = [];
let sb: Sandbox;
beforeEach(() => {
  sb = sandbox();
});
afterEach(async () => {
  for (const t of running.splice(0)) await t.close().catch(() => {});
  await stopSandboxProcesses(sb.home);
  for (const s of sockets) s.destroy();
  sockets.clear();
  for (const s of servers.splice(0)) await new Promise((r) => s.close(() => r(undefined)));
  sb.cleanup();
});

/** 200 KB that do not compress; the page fetches them twice, the second time from Chrome's cache. */
const FILE = randomBytes(200 * 1024);

async function site() {
  const server = createServer((req, res) => {
    if (req.url?.startsWith("/file")) {
      res.setHeader("content-type", "application/octet-stream");
      res.setHeader("cache-control", "max-age=3600");
      res.setHeader("access-control-allow-origin", "*");
      res.end(FILE);
      return;
    }
    const file = `http://localhost:${(server.address() as { port: number }).port}/file`;
    res.setHeader("content-type", "text/html");
    res.setHeader("cache-control", "no-store");
    res.end(`<!doctype html><title>Bytes</title><script>
      const get = () => fetch(${JSON.stringify(file)}).then((r) => r.arrayBuffer());
      get().then(get).then(() => { document.title = "loaded"; document.body.append("loaded"); });
    </script>`);
  });
  servers.push(server);
  server.on("connection", (s) => {
    s.on("error", () => {});
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

describe.skipIf(reason)("the bandwidth log with a real Chrome", () => {
  it("counts each host's bytes once, not a response Chrome's cache served, and reports them by host", async () => {
    const url = await site();
    addIdentity("meter", sb.env);
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [mcp, "--identity", "meter", "--headless"],
      env: sb.env as Record<string, string>,
      cwd: sb.home,
      stderr: "pipe",
    });
    running.push(transport);
    const client = new Client({ name: "bandwidth-chrome", version: "0.0.0" }, { capabilities: {} });
    await client.connect(transport);
    await client.callTool({ name: "browser_navigate", arguments: { url: `${url}/` } });
    await client.callTool({ name: "browser_wait_for", arguments: { text: "loaded" } });

    // The server writes the counts a couple of seconds behind.
    const report = () =>
      spawnSync(process.execPath, [cli, "bandwidth", "meter", "--since", "1h", "--json"], {
        env: { ...sb.env, TURNO_NO_INPUT: "1" },
        encoding: "utf8",
      });
    let r = report();
    expect(await waitFor(() => (r = report()).stdout.includes('"localhost"'), 15_000), r.stdout + r.stderr).toBe(true);
    expect(r.status, r.stderr).toBe(0);
    const json = JSON.parse(r.stdout) as {
      id: string;
      hosts: { host: string; requests: number; sent: number; received: number }[];
    };
    expect(json.id).toBe("browser:meter");
    const file = json.hosts.find((h) => h.host === "localhost");
    const page = json.hosts.find((h) => h.host === "127.0.0.1");
    // The file once (the second fetch came from Chrome's cache), with its headers.
    expect(file, r.stdout).toMatchObject({ requests: 1 });
    expect(file!.received).toBeGreaterThanOrEqual(FILE.length);
    expect(file!.received).toBeLessThan(FILE.length + 2048);
    expect(file!.sent).toBeGreaterThan(0);
    expect(page!.received).toBeGreaterThan(200);
    expect(page!.received).toBeLessThan(4096);
    expect(json.hosts[0]!.host).toBe("localhost");

    const table = spawnSync(process.execPath, [cli, "bandwidth", "meter"], {
      env: { ...sb.env, TURNO_NO_INPUT: "1" },
      encoding: "utf8",
    });
    expect(table.stdout).toMatch(/localhost\s+1\s+20\d\.\d KB/);
    expect(table.stdout).toContain("total");
  }, 120_000);
});
