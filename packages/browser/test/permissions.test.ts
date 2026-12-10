import { type Server, createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { parsePermissions, permissionProblems, permissionsEngineClash } from "../src/permissions.js";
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
  it("takes deny or ask for every site and a grant for named sites, and writes format 15", () => {
    expect(
      permissionProblems({ notifications: "deny", clipboard: { grant: ["https://docs.example"] }, camera: "ask" }),
    ).toEqual([]);
    expect(permissionProblems({ usb: "deny" })[0]).toMatch(/permissions\.usb is not a permission turno sets/);
    expect(permissionProblems({ geolocation: "allow" })).toEqual([
      'permissions.geolocation must be "deny", "ask" or { "grant": ["https://maps.example"] }',
    ]);
    // A grant for every site would let any page the agent opens read the clipboard.
    expect(permissionProblems({ clipboard: "grant" })[0]).toMatch(/"grant" must name its sites/);
    expect(permissionProblems({ geolocation: { grant: ["maps.example"] } })[0]).toMatch(
      /"maps.example" is not a site like https:\/\/maps.example/,
    );
    expect(permissionProblems({ geolocation: { grant: [] } })[0]).toMatch(/must be "deny", "ask" or/);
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
    expect(parsePermissions("notifications=deny, geolocation=grant@https://maps.example", undefined)).toEqual({
      notifications: "deny",
      geolocation: { grant: ["https://maps.example"] },
    });
    // Another grant adds its site.
    expect(
      parsePermissions("geolocation=grant@https://b.example:8443/", {
        geolocation: { grant: ["https://maps.example"] },
      }),
    ).toEqual({ geolocation: { grant: ["https://maps.example", "https://b.example:8443"] } });
    expect(
      parsePermissions("geolocation=default", {
        notifications: "deny",
        geolocation: { grant: ["https://maps.example"] },
      }),
    ).toEqual({ notifications: "deny" });
    expect(() => parsePermissions("clipboard=grant", undefined)).toThrow(/must name its site/);
    expect(() => parsePermissions("clipboard=grant@maps", undefined)).toThrow(/not a site like/);
    expect(parsePermissions("notifications=default", { notifications: "deny" })).toBeNull();
    expect(parsePermissions("default", { notifications: "deny" })).toBeNull();
    expect(() => parsePermissions("notifications", undefined)).toThrow(/takes name=state pairs/);
  });

  it("refuses to start an engine that would leave them unset", () => {
    const set = { notifications: "deny" as const };
    expect(permissionsEngineClash("chrome", set)).toBeUndefined();
    expect(permissionsEngineClash("lightpanda", undefined)).toBeUndefined();
    expect(permissionsEngineClash("lightpanda", set)).toMatch(/does not go with the lightpanda engine/);
    expect(permissionsEngineClash("attach", set)).toMatch(/does not go with attach mode/);
    expect(permissionsEngineClash("upstream", set)).toMatch(/a browser turno does not launch itself/);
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
    it("gives the sites what identity.json says, a grant only to the sites it names, and ask takes it back", async () => {
      const web = await site();
      onTestFinished(() => web.close());
      const origin = new URL(web.url).origin;
      writeIdentitySettings(
        "app",
        { permissions: { geolocation: "deny", notifications: { grant: [origin] } } },
        sb.env,
      );
      expect(await states(web.url)).toContain('"denied granted"');
      writeIdentitySettings(
        "app",
        { permissions: { geolocation: { grant: [origin] }, notifications: "deny" } },
        sb.env,
      );
      expect(await states(web.url)).toContain('"granted denied"');
      // The same page on another host name is another site: the grant does not reach it.
      writeIdentitySettings("app", { permissions: { geolocation: { grant: ["http://localhost:1"] } } }, sb.env);
      expect(await states(web.url)).toMatch(/"prompt /);
      writeIdentitySettings("app", { permissions: { geolocation: "ask" } }, sb.env);
      expect(await states(web.url)).toMatch(/"prompt /);
    }, 180_000);
  },
);
