import type { Frame, Locator, Page } from "patchright-core";
import type { SecretStore } from "turno-core/secrets";
import type { IdentityRef } from "./engine.js";
import type { HumanInput } from "./human-input.js";
import type { IdentityPolicy } from "./policy.js";
import type { Redactor, VaultGuard } from "./redact.js";
import { codeFromHelper, codeHelper } from "./code-helper.js";
import { totp, totpSecondsLeft } from "./totp.js";
import type { TurnoTool } from "./tools.js";
import { type ToolSchema, upstream } from "./upstream.js";
import { type Credential, VaultError, type VaultSite, originAllowed, readCredential, vaultSite } from "./vault.js";
import { names as commandNames } from "./names.js";
import { offersPasskey, passkeyUnavailable, rpMismatch, signInWithPasskey, usablePasskeys } from "./login-passkey.js";
import type { VaultAuthenticators } from "./virtual-authenticator.js";

/**
 * `browser_login`: fills a site's username, password and current one-time code from
 * the identity's vault into the sign-in form of the current page. The model names the site; it
 * never sees, sends or receives a value:
 *
 * - The page (its main frame) must be on one of the origins the site was stored with, and only
 *   frames of those origins are filled, so a model led to another site cannot spend the
 *   credentials there.
 * - A password goes only into `<input type="password">`; a username and a code only into text
 *   inputs. A field the model names by ref must pass the same check.
 * - Before anything is filled, the values join the host's redactor, so no result or error of
 *   this server shows them from then on, and the page is held by the vault guard, which refuses
 *   the script tools on it until it navigates.
 * - It then submits the form (Enter in the last filled field), unless the identity chose
 *   `turno browser vault submit <id> confirm` or its policy says `autoSubmit: false`: then the
 *   model clicks the sign-in button itself, as a separate, visible step. The result says which.
 * - A site that holds passkeys signs in with one instead (`login-passkey.ts`), when the method
 *   asks for it, or by default (`auto`) when the page offers a passkey sign-in or the site has no
 *   password.
 * - A one-time code comes from the site's TOTP secret, or, without one, from the one-time code
 *   helper `TURNO_BROWSER_CODE_HELPER` names (`code-helper.ts`), for a code sent by email or SMS.
 */

/** What the host gives `browser_login`. */
export interface VaultAccess {
  identity: IdentityRef;
  redactor: Redactor;
  guard: VaultGuard;
  /** The secret store (tests inject a fake); default: this machine's. */
  store?: SecretStore;
  /**
   * Runs before a value goes into the page: a recording saves its trace and holds the page,
   * so the fill is never traced or screenshotted (`recordings.ts`).
   */
  beforeFill?: (page: Page) => Promise<void>;
  /**
   * Human-like input, when the identity's humanize is on: each value is typed key by key into
   * its field, as `browser_type` would. Keys go to Chrome's input pipeline and nowhere else:
   * not into a result (the redactor), a trace (`beforeFill` stopped it) or a log.
   */
  input?: HumanInput;
  /** The devtools recording the agent runs now ("a trace", "a video"), or undefined. */
  devtools?: () => string | undefined;
  /** The identity's policy as the server started: TOTP off, or never submitting (`policy.ts`). */
  policy?: IdentityPolicy;
  /** Chrome's virtual authenticator for stored passkeys; undefined on an engine without it. */
  authenticators?: VaultAuthenticators;
  /** The call asked for a JSON result (`_meta.json`). */
  json?: boolean;
}

export type LoginField = "username" | "password" | "code";
type Field = LoginField;

const TEXT =
  ':not([type="password"]):not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"])';
/**
 * Where `browser_login` looks for each field: the first visible match, main frame first. Teach
 * mode reads the same selectors in the page to know which fields a sign-in it folds will fill.
 */
export const LOGIN_SELECTORS: Record<Field, string> = {
  password: 'input[type="password"]',
  username: [
    'input[autocomplete~="username" i]',
    'input[type="email"]',
    'input[autocomplete~="email" i]',
    'input[name*="user" i]',
    'input[id*="user" i]',
    'input[name*="email" i]',
    'input[id*="email" i]',
    'input[name*="login" i]',
    'input[id*="login" i]',
    'input[name="identifier" i]',
  ]
    .map((s) => `${s}${TEXT}`)
    .join(", "),
  code: [
    'input[autocomplete="one-time-code" i]',
    'input[name*="otp" i]',
    'input[id*="otp" i]',
    'input[name*="totp" i]',
    'input[name*="2fa" i]',
    'input[name*="mfa" i]',
    'input[name*="code" i]',
    'input[id*="code" i]',
  ]
    .map((s) => `${s}${TEXT}`)
    .join(", "),
};

/**
 * How the result says the form was submitted (Enter in a field of a form, or the page moved to
 * another address): a replay skips the person's own submit of a taught sign-in after it.
 */
export const SUBMITTED = "Submitted the form";
/**
 * How the result says Enter was pressed in a field that is in no form, with the page still at its
 * address: a replay skips the person's own Enter after it, not a click.
 */
export const PRESSED = "Pressed Enter";

/** How long a filled one-time code stays redacted. */
const CODE_REDACT_MS = 10 * 60_000;
/** A code with less than this left is not used; the tool waits for the next one. */
const MIN_CODE_SECONDS = 3;
/**
 * Without an earlier fill of the site on this server, a code the helper finds may be this old: the
 * person or the agent may have sent the password a few minutes before.
 */
const CODE_LOOKBACK_MS = 10 * 60_000;

function schema(): ToolSchema {
  const z = upstream().utils.z;
  const ref = (what: string) =>
    z
      .string()
      .optional()
      .describe(
        `Ref (from the page snapshot) or selector of the ${what} field, only when the tool does not find it by itself`,
      );
  return {
    name: "browser_login",
    title: "Fill a sign-in form from the vault",
    description: [
      "Fill the sign-in form of the current page with the username, password and current one-time code stored for a site in this browser identity's vault (a code sent by email or SMS comes from the person's one-time code helper, when they set one; the call then waits for it).",
      "You name the site; the values are never shown to you, and they are hidden from every later result of this server.",
      "The current page must be on the site's own sign-in page (the origins it was stored with).",
      "Fields found on the page are filled (a two-step sign-in needs one call per step), then submitted unless the identity turned that off: click the sign-in button yourself only if the result says nothing was submitted.",
      "A site that holds a passkey signs in with it when the page offers one (pass the passkey button's ref when you see it); the result says which method was used.",
      `The person adds credentials with \`${commandNames().browser} vault add <identity> <site>\`.`,
    ].join(" "),
    inputSchema: z.object({
      site: z.string().describe("The site key in the vault, for example github"),
      method: z
        .enum(["auto", "passkey", "password"])
        .optional()
        .describe(
          "auto (default): a stored passkey when the page offers a passkey sign-in or the site has no password, else the password; passkey or password: only that one",
        ),
      ref: z
        .string()
        .optional()
        .describe(
          "Ref (from the page snapshot) or selector of the page's passkey sign-in button, to sign in with a stored passkey",
        ),
      usernameField: ref("username"),
      passwordField: ref("password"),
      codeField: ref("one-time code"),
    }),
    type: "action",
  };
}

/** The element's type and the origin of its frame, to check a field before a value goes in. */
async function describeField(locator: Locator): Promise<{ tag: string; type: string; origin: string } | undefined> {
  return await locator
    .evaluate(
      (el) => ({
        tag: el.tagName.toLowerCase(),
        type: ((el as HTMLInputElement).type || "text").toLowerCase(),
        origin: el.ownerDocument.location.origin,
      }),
      undefined,
      {
        timeout: 2_000,
      },
    )
    .catch(() => undefined);
}

const TEXT_TYPES = new Set(["text", "email", "tel", "number", "search", "url"]);

function fits(field: Field, d: { tag: string; type: string }): boolean {
  if (d.tag !== "input") return false;
  return field === "password" ? d.type === "password" : TEXT_TYPES.has(d.type);
}

/** The first visible field of this kind in the allowed frames, main frame first. */
async function findField(frames: Frame[], field: Field): Promise<Locator | undefined> {
  for (const frame of frames) {
    const locator = frame.locator(LOGIN_SELECTORS[field]).filter({ visible: true }).first();
    if ((await locator.count().catch(() => 0)) > 0) return locator;
  }
  return undefined;
}

/** A field the model named: a snapshot ref or a selector, checked like a found one. */
async function namedField(page: Page, target: string, field: Field, site: VaultSite): Promise<Locator> {
  const locator = (/^(f\d+)?e\d+$/.test(target) ? page.getByRef(target) : page.locator(target)).first();
  const d = await describeField(locator);
  if (!d) throw new VaultError(`the ${field} field ${target} is not on the page; take a new snapshot`);
  if (!fits(field, d))
    throw new VaultError(
      `${target} is a ${d.tag}${d.tag === "input" ? ` of type ${d.type}` : ""}, not a ${field === "password" ? "password field" : "text field"}; the ${field} goes only into one`,
    );
  if (!site.origins.includes(d.origin))
    throw new VaultError(
      `${target} is in a frame of ${d.origin}, not one of the site's origins (${site.origins.join(", ")})`,
    );
  return locator;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The tool. Its schema is built on first use, so importing the registry does not load the bundle. */
export function loginTool(): TurnoTool {
  let built: ToolSchema | undefined;
  /** When this server last filled each site's sign-in: a one-time code sent before is an old one. */
  const lastFill = new Map<string, Date>();
  return {
    get schema() {
      built ??= schema();
      return built;
    },
    async handle(ctx, params) {
      const vault = ctx.vault;
      if (!vault) throw new VaultError("browser_login needs a browser identity: this server runs without --identity");
      const devtools = vault.devtools?.();
      if (devtools)
        throw new VaultError(
          `browser_login is off while you record ${devtools} with the devtools capability (it would keep the filled values); stop it first`,
        );
      const recording = recordingReason(ctx.config);
      if (recording)
        throw new VaultError(
          `browser_login is off while this server records ${recording} (it would keep the filled values); start it without that option`,
        );
      const { id, env } = vault.identity;
      const siteKey = params.site as string;
      const found = vaultSite(id, siteKey, env);
      if (!found)
        throw new VaultError(
          `identity "${id}" has no credentials for "${siteKey}" in its vault; the person adds them with: ${commandNames().browser} vault add ${id} ${siteKey} --url <sign-in page>`,
        );
      const { site } = found;
      // The policy wins over the vault's own submit setting.
      const submit = vault.policy?.autoSubmit === false ? "confirm" : found.submit;
      const totpOff = vault.policy?.disabled?.includes("totp") === true;
      const page = ctx.stock?.currentPage();
      if (!page) throw new VaultError("no page is open; navigate to the sign-in page first");
      if (!originAllowed(site, page.url())) {
        throw new VaultError(
          `this page is on ${safeOrigin(page.url())}, not on an origin "${siteKey}" was stored for (${site.origins.join(", ")}); navigate to its sign-in page first`,
        );
      }
      const frames = page.frames().filter((f) => originAllowed(site, f.url()));
      const store = { env, ...(vault.store ? { store: vault.store } : {}) };

      const method = (params.method as "auto" | "passkey" | "password" | undefined) ?? "auto";
      const unavailable =
        method === "password" ? undefined : passkeyUnavailable(vault.authenticators, vault.policy, ctx.engine);
      if (method === "passkey" && unavailable)
        throw new VaultError(`browser_login cannot use a passkey: ${unavailable}`);
      if (method === "passkey" && site.passkeys === 0)
        throw new VaultError(
          `"${siteKey}" holds no passkey in the vault of identity "${id}": sign in with method "password"`,
        );
      let read: Credential | undefined;
      if (method !== "password" && !unavailable && site.passkeys > 0 && vault.authenticators) {
        read = await readCredential(id, siteKey, store);
        const usable = usablePasskeys(page, site, read, vault.policy);
        const wanted =
          method === "passkey" ||
          read.password === undefined ||
          params.ref !== undefined ||
          (usable.length > 0 && (await offersPasskey(page, site, usable, vault.authenticators)));
        if (wanted) {
          const json = vault.json === true;
          if (!usable.length) return rpMismatch({ page, siteKey, credential: read, site, json });
          const humanized = vault.input && vault.input.levelFor(page) !== "off" ? vault.input : undefined;
          return await signInWithPasskey(
            {
              page,
              siteKey,
              site,
              identity: id,
              credential: read,
              authenticators: vault.authenticators,
              policy: vault.policy,
              submits: submit === "auto",
              ref: params.ref as string | undefined,
              usernameField: params.usernameField as string | undefined,
              redact: (value, label) => vault.redactor.add(value, label),
              hold: (held) => vault.guard.mark(held),
              ...(vault.beforeFill ? { beforeFill: vault.beforeFill } : {}),
              human: (locator) => (humanized ? humanized.wrapLocator(locator, page) : locator),
              env,
              json,
              snapshot: async () =>
                ctx.stock ? await ctx.stock.call("browser_snapshot", {}, { snapshot: true }) : undefined,
            },
            usable,
          );
        }
      }

      const fields = new Map<Field, Locator>();
      for (const field of ["username", "password", "code"] as const) {
        const named = params[`${field}Field`] as string | undefined;
        const locator = named ? await namedField(page, named, field, site) : await findField(frames, field);
        if (locator) fields.set(field, locator);
      }
      if (!fields.size) {
        throw new VaultError(
          `found no username, password or one-time code field on ${safeOrigin(page.url())}; take a snapshot and pass the field's ref as usernameField, passwordField or codeField`,
        );
      }

      const credential: Credential = read ?? (await readCredential(id, siteKey, store));
      if (credential.password === undefined || credential.username === undefined)
        throw new VaultError(
          `"${siteKey}" holds passkeys only, no password${unavailable ? `, and ${unavailable.replace(/: sign in with method "password"$/, "")}` : ': sign in with method "passkey"'}`,
        );
      const skipped: string[] = [];
      let code: string | undefined;
      if (fields.has("code")) {
        if (totpOff) {
          fields.delete("code");
          skipped.push("the one-time code (the identity's policy turns TOTP off)");
        } else if (!credential.totp) {
          const helper = codeHelper(env);
          if (!helper) {
            fields.delete("code");
            skipped.push(
              "the one-time code (no TOTP secret is stored for this site, and no one-time code helper is set)",
            );
          } else {
            const since = lastFill.get(siteKey) ?? new Date(Date.now() - CODE_LOOKBACK_MS);
            code = await codeFromHelper(
              helper,
              { identity: id, site: siteKey, origin: safeOrigin(page.url()), since },
              env,
            );
            if (!code) {
              fields.delete("code");
              skipped.push("the one-time code (the one-time code helper had none)");
            }
          }
        } else {
          const left = totpSecondsLeft(credential.totp);
          if (left < MIN_CODE_SECONDS) await sleep(left * 1000 + 200);
          code = totp(credential.totp);
        }
      }
      if (!fields.size) throw new VaultError(`nothing to fill on ${safeOrigin(page.url())}: ${skipped.join("; ")}`);
      await vault.beforeFill?.(page);
      // Redact first: from here on no result or error of this server shows a value.
      vault.redactor.add(credential.username, `${siteKey} username`);
      vault.redactor.add(credential.password, `${siteKey} password`);
      if (code) vault.redactor.add(code, `${siteKey} one-time code`, CODE_REDACT_MS);
      vault.guard.mark(page);

      const values: Record<Field, string | undefined> = {
        username: credential.username,
        password: credential.password,
        code,
      };
      const filled: Field[] = [];
      let last: Locator | undefined;
      let lastField: Locator | undefined;
      // With humanize on, the fields are clicked into and typed key by key (`human-input.ts`).
      const humanized = vault.input && vault.input.levelFor(page) !== "off" ? vault.input : undefined;
      for (const [field, found] of fields) {
        const locator = humanized ? humanized.wrapLocator(found, page) : found;
        try {
          await locator.fill(values[field]!, { timeout: 5_000 });
        } catch (error) {
          throw new VaultError(`could not fill the ${field} field: ${vault.redactor.text(firstLine(error))}`);
        }
        filled.push(field);
        last = locator;
        lastField = found;
      }

      if (filled.includes("username") || filled.includes("password"))
        lastFill.set(siteKey, new Date(Date.now() - 5_000));
      const names = filled.map((f) => (f === "code" ? "one-time code" : f));
      const lines = [
        `Filled the ${list(names)} of "${siteKey}" from the vault of identity "${id}" on ${safeOrigin(page.url())}. The values are hidden as [vault: ...] in every result.`,
      ];
      if (skipped.length) lines.push(`Not filled: ${skipped.join("; ")}.`);
      if (submit === "auto" && last) {
        // Enter sends a form only from a field of one; without a form the page may act on it or not.
        const inForm = await lastField!
          .evaluate((el) => !!(el as HTMLInputElement).form, undefined, { timeout: 2_000 })
          .catch(() => false);
        const before = page.url();
        await last.press("Enter", { timeout: 5_000 });
        await page.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => {});
        if (inForm || page.url() !== before)
          lines.push(`${SUBMITTED} (this identity submits sign-ins itself). Check the page below for the result.`);
        else
          lines.push(
            `${PRESSED} in the last filled field, which is in no form, and the page stayed at its address: if it did not sign in, click its sign-in button yourself (it is in the snapshot below).`,
          );
      } else {
        lines.push("Nothing was submitted: click the sign-in button yourself (it is in the snapshot below).");
      }
      const snapshot = ctx.stock ? await ctx.stock.call("browser_snapshot", {}, { snapshot: true }) : undefined;
      const text = [`### Result`, ...lines].join("\n");
      return { content: [{ type: "text", text }, ...(snapshot?.content ?? [])] };
    },
  };
}

/**
 * What of the server's config records page content a filled value would end up in. The devtools
 * capability alone records nothing (a trace or video starts only when the agent asks), so it is
 * checked per call instead (`VaultAccess.devtools`).
 */
export function recordingReason(config: unknown): string | undefined {
  const c = config as {
    saveSession?: boolean;
    saveVideo?: unknown;
    browser?: { contextOptions?: { recordHar?: unknown; recordVideo?: unknown } };
  };
  if (c.saveSession) return "the session (--save-session)";
  if (c.saveVideo || c.browser?.contextOptions?.recordVideo) return "video (--save-video)";
  if (c.browser?.contextOptions?.recordHar) return "a HAR file (recordHar)";
  return undefined;
}

function list(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function safeOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "this page";
  }
}

function firstLine(error: unknown): string {
  return String((error as Error)?.message ?? error).split("\n")[0] ?? "";
}
