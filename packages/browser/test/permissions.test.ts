import { type Server, createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { parsePermissions, permissionProblems } from "../src/permissions.js";
import { readIdentitySettings, writeIdentitySettings } from "../src/settings.js";
import { chromeUnavailable, stopSandboxProcesses } from "./helpers/chrome.js";
import { type Sandbox, sandbox } from "./helpers/sandbox.js";

/**
 * identity.json `permissions`: what the identity's sites may use without asking. The rules, and
 * against a real Google Chrome (headless) through the built server, what a page reads.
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

describe("permissions in identity.json", () => {
  it("takes grant, deny or ask for the names turno sets, and writes format 15", () => {
    expect(permissionProblems({ notifications: "deny", clipboard: "grant", camera: "ask" })).toEqual([]);
    expect(permissionProblems({ usb: "deny" })[0]).toMatch(/permissions\.usb is not a permission turno sets/);
    expect(permissionProblems({ geolocation: "allow" })).toEqual([
      'permissions.geolocation must be "grant", "deny" or "ask"',
    ]);
    expect(permissionProblems(["notifications"])[0]).toMatch(/permissions must be an object/);
    writeIdentitySettings("app", { permissions: { notifications: "deny" } }, sb.env);
    expect(readIdentitySettings("app", sb.env)).toMatchObject({ version: 15, permissions: { notifications: "deny" } });
    expect(() => writeIdentitySettings("app", { attach: "auto" }, sb.env)).toThrow(
      /permissions does not go with attach/,
    );
    expect(() => writeIdentitySettings("app", { engine: "lightpanda" }, sb.env)).toThrow(
      /permissions does not go with engine "lightpanda"/,
    );
  });

  it("merges name=state pairs into the current ones; default gives a name back to the profile", () => {
    expect(parsePermissions("notifications=deny, geolocation=grant", undefined)).toEqual({
      notifications: "deny",
      geolocation: "grant",
    });
    expect(parsePermissions("geolocation=default", { notifications: "deny", geolocation: "grant" })).toEqual({
      notifications: "deny",
    });
    expect(parsePermissions("notifications=default", { notifications: "deny" })).toBeNull();
    expect(parsePermissions("default", { notifications: "deny" })).toBeNull();
    expect(() => parsePermissions("notifications", undefined)).toThrow(/takes name=state pairs/);
  });
});

async function site(): Promise<{ url: string; close(): Promise<void> }> {
  const server: Server = createServer((_req, res) => {
    res.setHeader("content-type", "text/html");
    res.end("<title>app</title><p>app</p>");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  // localhost: a secure context, where the permission APIs exist.
  return { url: `http://localhost:${port}/`, close: () => new Promise((r) => server.close(() => r())) };
}

async function states(url: string): Promise<string> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [bin, "--identity", "app", "--headless"],
    env: sb.env as Record<string, string>,
    cwd: sb.home,
    stderr: "pipe",
  });
  running.push(transport);
  const client = new Client({ name: "permissions", version: "0.0.0" });
  await client.connect(transport);
  try {
    await client.callTool({ name: "browser_navigate", arguments: { url } });
    const res = await client.callTool(
      {
        name: "browser_evaluate",
        arguments: {
          function:
            "async () => [await navigator.permissions.query({ name: 'geolocation' }).then((p) => p.state), await Promise.race([Notification.requestPermission(), new Promise((r) => setTimeout(() => r('waiting'), 3000))])].join(' ')",
        },
      },
      undefined,
      { timeout: 60_000 },
    );
    return (res.content as { text?: string }[]).map((c) => c.text ?? "").join("\n");
  } finally {
    await transport.close();
    await stopSandboxProcesses(sb.home);
  }
}

describe.skipIf(reason !== undefined)(
  reason ? `permissions on a real Chrome (skipped: ${reason})` : "permissions on a real Chrome",
  () => {
    it("gives every site what identity.json says, and ask takes a grant back", async () => {
      const web = await site();
      onTestFinished(() => web.close());
      writeIdentitySettings("app", { permissions: { geolocation: "deny", notifications: "grant" } }, sb.env);
      expect(await states(web.url)).toContain('"denied granted"');
      writeIdentitySettings("app", { permissions: { geolocation: "grant", notifications: "deny" } }, sb.env);
      expect(await states(web.url)).toContain('"granted denied"');
      writeIdentitySettings("app", { permissions: { geolocation: "ask" } }, sb.env);
      expect(await states(web.url)).toMatch(/"prompt /);
    }, 180_000);
  },
);
