import type { BrowserContext } from "patchright-core";

/**
 * What an identity's sites may use without asking: notifications, location, the clipboard, the
 * camera and microphone, MIDI (identity.json `permissions`, format 15). Each is `grant`, `deny` or
 * `ask` for every site the identity opens.
 *
 * In a Chrome with a window, a site that asks (`Notification.requestPermission()`, say) gets
 * Chrome's prompt, and the promise waits until a person answers it: an agent's page can wait
 * forever. Headless, Chrome answers some by itself (notifications are denied) and leaves others
 * at "prompt". `deny` answers at once with no prompt, `grant` lets the site use it, and `ask`
 * brings back Chrome's prompt, taking back an earlier grant or denial the profile kept.
 *
 * Set through Chrome's DevTools protocol (`Browser.setPermission`) each time turno opens the
 * identity's Chrome, so the setting wins over what the profile remembers; a name left out stays
 * as the profile has it.
 */

const PERMISSION_NAMES = ["notifications", "geolocation", "clipboard", "camera", "microphone", "midi"] as const;
type PermissionName = (typeof PERMISSION_NAMES)[number];

const PERMISSION_STATES = ["grant", "deny", "ask"] as const;
type PermissionState = (typeof PERMISSION_STATES)[number];

export type Permissions = Partial<Record<PermissionName, PermissionState>>;

/** Chrome's permission names behind each of ours: the clipboard is two. */
const CHROME_NAMES: Record<PermissionName, readonly string[]> = {
  notifications: ["notifications"],
  geolocation: ["geolocation"],
  clipboard: ["clipboard-read", "clipboard-write"],
  camera: ["camera"],
  microphone: ["microphone"],
  midi: ["midi"],
};

const SETTING: Record<PermissionState, "granted" | "denied" | "prompt"> = {
  grant: "granted",
  deny: "denied",
  ask: "prompt",
};

/** The problems with identity.json `permissions`, as sentences. */
export function permissionProblems(value: unknown): string[] {
  if (value === undefined) return [];
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return [`permissions must be an object like { "notifications": "deny" }`];
  const out: string[] = [];
  for (const [name, state] of Object.entries(value)) {
    if (!(PERMISSION_NAMES as readonly string[]).includes(name))
      out.push(`permissions.${name} is not a permission turno sets (it sets ${PERMISSION_NAMES.join(", ")})`);
    else if (!(PERMISSION_STATES as readonly unknown[]).includes(state))
      out.push(`permissions.${name} must be "grant", "deny" or "ask"`);
  }
  return out;
}

/**
 * `notifications=deny,geolocation=grant` as a change to `current`: a name set to `default`
 * leaves it to the profile again, and `default` alone removes them all (null).
 */
export function parsePermissions(text: string, current: Permissions | undefined): Permissions | null {
  const trimmed = text.trim();
  if (trimmed === "default") return null;
  const next: Permissions = { ...current };
  for (const part of trimmed.split(",")) {
    const m = /^\s*([a-z-]+)\s*=\s*([a-z]+)\s*$/.exec(part);
    if (!m)
      throw new Error(
        `--permissions takes name=state pairs like notifications=deny,geolocation=grant (state: grant, deny, ask or default), not "${part.trim()}"`,
      );
    const [, name, state] = m as unknown as [string, string, string];
    if (!(PERMISSION_NAMES as readonly string[]).includes(name))
      throw new Error(`--permissions: ${name} is not a permission turno sets (it sets ${PERMISSION_NAMES.join(", ")})`);
    if (state === "default") delete next[name as PermissionName];
    else if ((PERMISSION_STATES as readonly string[]).includes(state))
      next[name as PermissionName] = state as PermissionState;
    else throw new Error(`--permissions: ${name} must be grant, deny, ask or default, not "${state}"`);
  }
  return Object.keys(next).length ? next : null;
}

/** One line for `show`: `notifications deny, geolocation grant`. */
export function describePermissions(permissions: Permissions | undefined): string | undefined {
  const parts = Object.entries(permissions ?? {}).map(([name, state]) => `${name} ${state}`);
  return parts.length ? parts.join(", ") : undefined;
}

/**
 * Sets the identity's permissions in its Chrome, for every site, through a DevTools session on
 * the browser. Chrome keeps such a setting only while the session that set it is attached, so the
 * session stays open for the browser's life (a page's session would end with that page). Throws
 * when Chrome refuses one, naming it: a setting the person chose that did not take must not look
 * as if it did.
 */
export async function applyPermissions(context: BrowserContext, permissions: Permissions | undefined): Promise<void> {
  const entries = Object.entries(permissions ?? {}) as [PermissionName, PermissionState][];
  if (!entries.length) return;
  const browser = context.browser();
  if (!browser) throw new Error("Chrome did not take the identity's permissions: its browser cannot be reached");
  const cdp = await browser.newBrowserCDPSession();
  for (const [name, state] of entries)
    for (const chromeName of CHROME_NAMES[name]) {
      try {
        await cdp.send("Browser.setPermission", { permission: { name: chromeName }, setting: SETTING[state] });
      } catch (error) {
        await cdp.detach().catch(() => {});
        throw new Error(
          `Chrome did not take the identity's permission ${name}=${state} (${chromeName}): ${(error as Error).message}`,
        );
      }
    }
}
