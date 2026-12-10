import type { BrowserContext } from "patchright-core";

/**
 * What an identity's sites may use without asking: notifications, location, the clipboard, the
 * camera and microphone, MIDI (identity.json `permissions`, format 15). `deny` and `ask` hold for
 * every site the identity opens; `grant` names the sites it holds for.
 *
 * In a Chrome with a window, a site that asks (`Notification.requestPermission()`, say) gets
 * Chrome's prompt, and the promise waits until a person answers it: an agent's page can wait
 * forever. Headless, Chrome answers some by itself (notifications are denied) and leaves others
 * at "prompt". `deny` answers at once with no prompt, `{ "grant": ["https://maps.example"] }` lets
 * those sites use it, and `ask` brings back Chrome's prompt, taking back an earlier grant or
 * denial the profile kept. A grant has no form for every site: it would let any page the agent
 * opens read the clipboard (the system's, in a Chrome with a window) or use the camera.
 *
 * Set through Chrome's DevTools protocol (`Browser.setPermission`) each time turno opens the
 * identity's Chrome, so the setting wins over what the profile remembers; a name left out stays
 * as the profile has it.
 */

const PERMISSION_NAMES = ["notifications", "geolocation", "clipboard", "camera", "microphone", "midi"] as const;
type PermissionName = (typeof PERMISSION_NAMES)[number];

/** `deny` or `ask` for every site, or a grant for the sites it names (origins). */
type PermissionSetting = "deny" | "ask" | { grant: string[] };

export type Permissions = Partial<Record<PermissionName, PermissionSetting>>;

/** Chrome's permission names behind each of ours: the clipboard is two. */
const CHROME_NAMES: Record<PermissionName, readonly string[]> = {
  notifications: ["notifications"],
  geolocation: ["geolocation"],
  clipboard: ["clipboard-read", "clipboard-write"],
  camera: ["camera"],
  microphone: ["microphone"],
  midi: ["midi"],
};

/** `scheme://host[:port]` of an http(s) site, or undefined when `text` is not one as written. */
function siteOrigin(text: string): string | undefined {
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    return url.origin === text.replace(/\/$/, "") ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

const GRANT_FORM = `{ "grant": ["https://maps.example"] }`;

/** The problems with identity.json `permissions`, as sentences. */
export function permissionProblems(value: unknown): string[] {
  if (value === undefined) return [];
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return [`permissions must be an object like { "notifications": "deny" }`];
  const out: string[] = [];
  for (const [name, setting] of Object.entries(value)) {
    if (!(PERMISSION_NAMES as readonly string[]).includes(name)) {
      out.push(`permissions.${name} is not a permission turno sets (it sets ${PERMISSION_NAMES.join(", ")})`);
      continue;
    }
    if (setting === "deny" || setting === "ask") continue;
    if (setting === "grant") {
      out.push(
        `permissions.${name} "grant" must name its sites, like ${GRANT_FORM}: a grant for every site would let any page use it`,
      );
      continue;
    }
    const grant = (setting as { grant?: unknown } | null)?.grant;
    const keys = typeof setting === "object" && setting !== null ? Object.keys(setting) : [];
    if (!Array.isArray(grant) || keys.length !== 1 || !grant.length) {
      out.push(`permissions.${name} must be "deny", "ask" or ${GRANT_FORM}`);
      continue;
    }
    for (const site of grant)
      if (typeof site !== "string" || !siteOrigin(site))
        out.push(`permissions.${name}.grant: ${JSON.stringify(site)} is not a site like https://maps.example`);
  }
  return out;
}

/**
 * `notifications=deny,geolocation=grant@https://maps.example` as a change to `current`: a grant
 * adds its site to the ones already granted, a name set to `default` leaves it to the profile
 * again, and `default` alone removes them all (null).
 */
export function parsePermissions(text: string, current: Permissions | undefined): Permissions | null {
  const trimmed = text.trim();
  if (trimmed === "default") return null;
  const next: Permissions = { ...current };
  const syntax = (part: string) =>
    new Error(
      `--permissions takes name=state pairs like notifications=deny,geolocation=grant@https://maps.example (state: grant@<site>, deny, ask or default), not "${part.trim()}"`,
    );
  for (const part of trimmed.split(",")) {
    const m = /^\s*([a-z-]+)\s*=\s*([a-z]+)(?:@(\S+))?\s*$/.exec(part);
    if (!m) throw syntax(part);
    const [, name, state, site] = m as unknown as [string, string, string, string | undefined];
    if (!(PERMISSION_NAMES as readonly string[]).includes(name))
      throw new Error(`--permissions: ${name} is not a permission turno sets (it sets ${PERMISSION_NAMES.join(", ")})`);
    const key = name as PermissionName;
    if (state === "grant") {
      if (!site)
        throw new Error(
          `--permissions: ${name}=grant must name its site, like ${name}=grant@https://maps.example: a grant for every site would let any page use it`,
        );
      const origin = siteOrigin(site);
      if (!origin) throw new Error(`--permissions: ${site} is not a site like https://maps.example`);
      const had = next[key];
      const sites = typeof had === "object" ? had.grant : [];
      next[key] = { grant: [...new Set([...sites, origin])] };
    } else if (site) throw syntax(part);
    else if (state === "default") delete next[key];
    else if (state === "deny" || state === "ask") next[key] = state;
    else throw new Error(`--permissions: ${name} must be grant@<site>, deny, ask or default, not "${state}"`);
  }
  return Object.keys(next).length ? next : null;
}

/** One line for `show`: `notifications deny, geolocation grant to https://maps.example`. */
export function describePermissions(permissions: Permissions | undefined): string | undefined {
  const parts = Object.entries(permissions ?? {}).map(([name, setting]) =>
    typeof setting === "object" ? `${name} grant to ${setting.grant.join(" ")}` : `${name} ${setting}`,
  );
  return parts.length ? parts.join(", ") : undefined;
}

/**
 * Sets the identity's permissions in its Chrome, through a DevTools session on the browser:
 * `deny` and `ask` for every site, a grant for each site it names. Chrome keeps such a setting
 * only while the session that set it is attached, so the session stays open for the browser's
 * life (a page's session would end with that page). Throws when Chrome refuses one, naming it: a
 * setting the person chose that did not take must not look as if it did.
 */
export async function applyPermissions(context: BrowserContext, permissions: Permissions | undefined): Promise<void> {
  const entries = Object.entries(permissions ?? {}) as [PermissionName, PermissionSetting][];
  if (!entries.length) return;
  const browser = context.browser();
  if (!browser) throw new Error("Chrome did not take the identity's permissions: its browser cannot be reached");
  const cdp = await browser.newBrowserCDPSession();
  for (const [name, setting] of entries) {
    const calls =
      typeof setting === "object"
        ? setting.grant.map((origin) => ({ setting: "granted" as const, origin, label: `grant@${origin}` }))
        : [{ setting: setting === "deny" ? ("denied" as const) : ("prompt" as const), label: setting }];
    for (const chromeName of CHROME_NAMES[name])
      for (const call of calls) {
        try {
          await cdp.send("Browser.setPermission", {
            permission: { name: chromeName },
            setting: call.setting,
            ...("origin" in call ? { origin: call.origin } : {}),
          });
        } catch (error) {
          await cdp.detach().catch(() => {});
          throw new Error(
            `Chrome did not take the identity's permission ${name}=${call.label} (${chromeName}): ${(error as Error).message}`,
          );
        }
      }
  }
}

/**
 * Why `engine` cannot run with the identity's permissions, or undefined: only turno's own Chrome
 * sets them (attach mode leaves your Chrome's permissions alone; Lightpanda and Camoufox have none).
 */
export function permissionsEngineClash(engine: string, permissions: Permissions | undefined): string | undefined {
  if (!permissions || !Object.keys(permissions).length || engine === "chrome") return undefined;
  const what =
    engine === "upstream"
      ? "a browser turno does not launch itself (--isolated, --cdp-endpoint, --extension)"
      : engine === "attach"
        ? "attach mode, where your Chrome keeps the permissions you gave it"
        : `the ${engine} engine`;
  return `identity.json permissions does not go with ${what}: only the Chrome turno launches sets them. Remove them (turno-browser set <id> --permissions default) or let turno launch Chrome.`;
}
