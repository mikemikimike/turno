import type { Locator, Page } from "patchright-core";
import type { ToolResult } from "./upstream.js";

/**
 * Keeps vault values out of everything the model reads. Once `browser_login` fills a
 * username, a password or a one-time code into a page, the host passes every tool result and
 * error of this server through `redact`, so the value never comes back: not in the page
 * snapshot (a filled textbox shows its value there), not in a network request body, a console
 * message or an evaluate result.
 *
 * Each value is matched as typed and in the encodings a page or a tool turns it into: URL and
 * form encoding, a JSON string, HTML entities. What it cannot catch is a value the page or a
 * script transforms some other way (base64, hashed, reversed), or a screenshot; the host also
 * refuses the tools that run arbitrary script on a page that holds vault values (`guard`).
 */

/** Values shorter than this are not redacted: replacing "ab" everywhere would wreck the snapshot. */
const MIN_LENGTH = 4;

interface Entry {
  label: string;
  /** What the value reads in a result: `[vault: <label>]` unless set. */
  mark?: string;
  variants: string[];
  /** When the value stops being redacted (one-time codes); undefined: for the life of the server. */
  until?: number;
}

function htmlEscape(v: string): string {
  return v
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** The forms a value takes in page text, request bodies and JSON. */
export function variantsOf(value: string): string[] {
  const out = new Set([value]);
  const uri = encodeURIComponent(value);
  out.add(uri);
  out.add(uri.replace(/%20/g, "+"));
  // URLSearchParams also escapes these, which encodeURIComponent leaves.
  out.add(new URLSearchParams({ v: value }).toString().slice(2));
  out.add(JSON.stringify(value).slice(1, -1));
  out.add(htmlEscape(value));
  return [...out].filter((v) => v.length >= MIN_LENGTH);
}

/** Most values read from sensitive fields kept at once; the oldest go first. */
const MAX_FIELD_VALUES = 256;
/** Most cookie and storage values masked at once (`storage-mask.ts`); the oldest go first. */
const MAX_MASKED_VALUES = 4096;

export class Redactor {
  private readonly entries = new Map<string, Entry>();
  private readonly fields = new Set<string>();
  private readonly masked = new Set<string>();

  /** Redact `value` from now on, shown as `[vault: <label>]`; `ttlMs` for a one-time code. */
  add(value: string, label: string, ttlMs?: number, now: number = Date.now()): void {
    if (value.length < MIN_LENGTH) return;
    this.fields.delete(value);
    this.masked.delete(value);
    this.entries.set(value, {
      label,
      variants: variantsOf(value),
      ...(ttlMs !== undefined ? { until: now + ttlMs } : {}),
    });
  }

  /**
   * Redact a value read from a sensitive field of a page, whoever typed it (the person, a page
   * script), shown as `mark`; `ttlMs` for a one-time code. A value the vault already hides
   * keeps its vault label.
   */
  addField(value: string, mark: string, ttlMs?: number, now: number = Date.now()): void {
    if (value.length < MIN_LENGTH) return;
    const known = this.entries.get(value);
    if (known && !this.fields.has(value) && !this.masked.has(value)) return;
    this.masked.delete(value);
    this.fields.delete(value);
    this.fields.add(value);
    this.entries.set(value, {
      label: "sensitive field",
      mark,
      variants: variantsOf(value),
      ...(ttlMs !== undefined ? { until: now + ttlMs } : {}),
    });
    for (const old of this.fields) {
      if (this.fields.size <= MAX_FIELD_VALUES) break;
      this.fields.delete(old);
      this.entries.delete(old);
    }
  }

  /**
   * Mask a cookie or web storage value from now on, shown as `mark` (`storage-mask.ts`): a
   * session cookie read by any tool, `document.cookie` included. A value the vault or a
   * sensitive field already hides keeps its label.
   */
  addMasked(value: string, mark: string): void {
    if (value.length < MIN_LENGTH) return;
    if (this.masked.has(value)) {
      // Seen again: it moves to the end, so the values still in the browser are the last to go.
      this.masked.delete(value);
      this.masked.add(value);
      return;
    }
    if (this.entries.has(value)) return;
    this.masked.add(value);
    this.entries.set(value, { label: "masked value", mark, variants: variantsOf(value) });
    for (const old of this.masked) {
      if (this.masked.size <= MAX_MASKED_VALUES) break;
      this.masked.delete(old);
      this.entries.delete(old);
    }
  }

  /** True when there is something to redact. */
  get active(): boolean {
    return this.entries.size > 0;
  }

  /** True when `text` holds a value this redactor hides, in any of its forms. */
  covers(text: string, now: number = Date.now()): boolean {
    return this.labelsIn(text, () => true, now).length > 0;
  }

  /**
   * The labels of the values found in `text` whose label passes `which` (a recorder looks for
   * passwords and one-time codes in a trace before it keeps it).
   */
  labelsIn(text: string, which: (label: string) => boolean, now: number = Date.now()): string[] {
    const found = new Set<string>();
    for (const e of this.entries.values()) {
      if ((e.until !== undefined && now > e.until) || !which(e.label)) continue;
      if (e.variants.some((v) => text.includes(v))) found.add(e.label);
    }
    return [...found];
  }

  text(text: string, now: number = Date.now()): string {
    if (!this.entries.size || !text) return text;
    const pairs: [string, string][] = [];
    for (const [value, e] of this.entries) {
      if (e.until !== undefined && now > e.until) {
        this.entries.delete(value);
        this.fields.delete(value);
        this.masked.delete(value);
        continue;
      }
      for (const v of e.variants) pairs.push([v, e.mark ?? `[vault: ${e.label}]`]);
    }
    // Longest first, so a value inside another value's encoding is handled by the longer one.
    pairs.sort((a, b) => b[0].length - a[0].length);
    let out = text;
    for (const [v, mark] of pairs) if (out.includes(v)) out = out.split(v).join(mark);
    return out;
  }

  /** A tool result with every text part (and any string in structured content) redacted. */
  result(result: ToolResult, now: number = Date.now()): ToolResult {
    if (!this.entries.size) return result;
    const content = result.content.map((part) =>
      part.type === "text" ? { ...part, text: this.text((part as { text: string }).text, now) } : part,
    );
    const out: ToolResult = { ...result, content };
    if (result.structuredContent !== undefined) {
      try {
        out.structuredContent = JSON.parse(this.text(JSON.stringify(result.structuredContent), now)) as unknown;
      } catch {
        delete out.structuredContent; // redaction broke the JSON: drop it rather than leak
      }
    }
    return out;
  }
}

/**
 * Tools that run arbitrary script in a page, refused on a page that holds vault values: the stock
 * ones and turno's `browser_evaluate_page`.
 */
export const SCRIPT_TOOLS: ReadonlySet<string> = new Set([
  "browser_evaluate",
  "browser_run_code_unsafe",
  "browser_evaluate_page",
]);

/**
 * The pages `browser_login` filled, while they show a filled document. A same-document navigation
 * (an in-page anchor, the history API) keeps the page held: the filled field is still there.
 * Another document (a submitted form, a new URL) releases it, and a filled document that comes
 * back (from the back/forward cache) holds it again. A filled document empties the fields that
 * were filled as it is hidden or unloaded, so neither that cache nor the browser's restore of a
 * form's fields brings a value back.
 * While a page is held, the host refuses `SCRIPT_TOOLS` on it, and on any page whose frames share
 * a security origin with one of its frames: reading a password field's value back through a
 * script is one line, and a script can encode it past any redaction.
 */
export class VaultGuard {
  private readonly pages = new Set<Page>();
  /** Every page that was ever held, with the marks of its filled documents. */
  private readonly watched = new Map<Page, { tag(): void; check(): void }>();
  /** Held pages whose document's mark could not be read: read again at the next `settled`. */
  private readonly unsure = new Set<Page>();
  /** The check of each watched page's last navigation, until it is done. */
  private readonly checks = new Map<Page, Promise<void>>();

  /**
   * Holds `page` from now on. In each of its frames, the password-like fields there now (open
   * shadow roots included) count as filled, and the fields `markFields` names are added to them.
   */
  mark(page: Page): void {
    this.pages.add(page);
    let watch = this.watched.get(page);
    if (!watch) {
      watch = this.watch(page);
      this.watched.set(page, watch);
    }
    watch.tag();
    for (const frame of page.frames()) {
      void Promise.resolve()
        .then(() => frame.evaluate(armClearOnCache, undefined, undefined, true))
        .catch(() => undefined);
    }
    // Read now, while the page is idle: a busy page later answers slowly.
    for (const frame of page.frames()) void filledOrigin(frame).catch(() => undefined);
  }

  /**
   * The fields about to be filled on a held page: each is emptied when its document goes into
   * the back/forward cache, whatever its type is by then (a show-password toggle makes it text)
   * and wherever it is (a frame, an open shadow root, outside any form). A field that cannot be
   * marked is not filled anyway: filling it fails on the same element.
   */
  async markFields(fields: Iterable<Pick<Locator, "evaluate">>): Promise<void> {
    await Promise.all(
      [...fields].map((field) =>
        Promise.resolve()
          .then(() => field.evaluate(armClearOnCache, undefined, { timeout: 2_000 }, true))
          .catch(() => undefined),
      ),
    );
  }

  /**
   * Watches the main frame of a page that was held: each document filled while it was held gets
   * a mark in its isolated world, which survives a same-document navigation and the back/forward
   * cache. After a navigation the page is held exactly when the document it shows carries one of
   * those marks, or when the mark cannot be read (it may be a filled document that is slow).
   */
  private watch(page: Page): { tag(): void; check(): void } {
    const main = page.mainFrame();
    const tokens = new Set<string>();
    let tagging: Promise<unknown> = Promise.resolve();
    const tag = () => {
      const token = `${Date.now()}-${Math.random()}`;
      tagging = Promise.all([
        tagging,
        Promise.resolve()
          .then(() =>
            main.evaluate(
              (t: string) => {
                (globalThis as Record<string, unknown>).__turnoVaultHeld = t;
              },
              token,
              undefined,
              true,
            ),
          )
          .then(
            () => tokens.add(token),
            () => undefined,
          ),
      ]);
    };
    const shown = async (): Promise<"held" | "free" | "unsure"> => {
      await tagging;
      if (!tokens.size || page.isClosed()) return "free";
      const seen = await withinMs(
        main.evaluate(() => (globalThis as Record<string, unknown>).__turnoVaultHeld, undefined, undefined, true),
        ORIGIN_READ_MS,
      ).catch(() => null);
      if (seen === null) return "unsure";
      return typeof seen === "string" && tokens.has(seen) ? "held" : "free";
    };
    const check = () => {
      const done = shown().then((state) => {
        if (state === "free") this.pages.delete(page);
        else this.pages.add(page);
        if (state === "unsure") this.unsure.add(page);
        else this.unsure.delete(page);
      });
      this.checks.set(page, done);
    };
    const onNavigated = (frame: OriginFrame) => {
      // Any frame of the page that navigated may hold another origin now.
      filledOrigins.delete(frame);
      if (frame === main) check();
    };
    page.on("framenavigated", onNavigated);
    page.once("close", () => {
      page.off("framenavigated", onNavigated);
      this.pages.delete(page);
      this.watched.delete(page);
      this.checks.delete(page);
      this.unsure.delete(page);
    });
    return { tag, check };
  }

  holds(page: Page | undefined): boolean {
    return !!page && this.pages.has(page);
  }

  /** Whether `page` is held only because its document's mark could not be read (a busy page). */
  unconfirmed(page: Page | undefined): boolean {
    return !!page && this.unsure.has(page);
  }

  /**
   * Waits until the checks of the watched pages' last navigations are done, so `holds` is
   * current. A page whose mark could not be read is read again first.
   */
  async settled(): Promise<void> {
    await Promise.all(this.checks.values());
    if (!this.unsure.size) return;
    for (const page of this.unsure) this.watched.get(page)?.check();
    await Promise.all(this.checks.values());
  }

  /**
   * `same` when another page of the same browser holds a fill and one of `page`'s frames shares
   * a security origin with one of the held page's frames: a script there can reach the filled
   * frame (`window.opener`, a named window, `parent`) and read the field. The origin is the
   * document's own (`self.origin`, read in the isolated world), so an about:blank popup counts
   * with its opener's origin. `page`'s frames are read on every call (a frame can change its
   * origin without changing its URL: a sandbox lifted and the frame reloaded); the held page's
   * are kept until that frame navigates. `unreadable` when an origin it needs cannot be read;
   * undefined otherwise.
   */
  async holdsNearby(page: Page | undefined): Promise<"same" | "unreadable" | undefined> {
    if (!page) return undefined;
    const held = [...this.pages].filter((h) => h !== page && !h.isClosed() && h.context() === page.context());
    if (!held.length) return undefined;
    const [heldOrigins, origins] = await Promise.all([
      Promise.all(held.flatMap((h) => h.frames().map(filledOrigin))),
      Promise.all(page.frames().map(securityOrigin)),
    ]);
    const filled = new Set(heldOrigins.filter((o): o is string => o !== undefined && o !== "null"));
    if (origins.some((o) => o !== undefined && o !== "null" && filled.has(o))) return "same";
    if (heldOrigins.includes(undefined) || origins.includes(undefined)) return "unreadable";
    return undefined;
  }
}

/**
 * Runs in the isolated world of a filled document (on an element: that field; on none: the
 * frame). Keeps the filled fields: the given one, and the password-like fields there now (a
 * password, or an `autocomplete` of a password or a one-time code), open shadow roots included.
 * Once per document, a capture listener for `pagehide` empties them when the document is hidden
 * (into the back/forward cache) or unloaded (whose fields the browser would otherwise restore on
 * going back), whatever their type is by then, along with the password-like fields found at that
 * moment. A form sent is already serialized by then. Only those: a checkbox, a radio or a hidden
 * field keeps its value.
 */
function armClearOnCache(field?: Element): void {
  type Store = { filled: Set<Element> };
  const global = globalThis as Record<string, unknown>;
  const passwordLike = (el: Element): boolean => {
    if (el.tagName !== "INPUT") return false;
    const input = el as HTMLInputElement;
    return input.type === "password" || /\b(current-password|new-password|one-time-code)\b/.test(input.autocomplete);
  };
  const found = (): Element[] => {
    const out: Element[] = [];
    const walk = (root: Document | ShadowRoot) => {
      for (const el of root.querySelectorAll("*")) {
        if (passwordLike(el)) out.push(el);
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(document);
    return out;
  };
  let store = global.__turnoVaultFilled as Store | undefined;
  if (!store) {
    const made: Store = { filled: new Set() };
    store = made;
    global.__turnoVaultFilled = made;
    addEventListener(
      "pagehide",
      () => {
        for (const el of new Set([...made.filled, ...found()])) {
          if ("value" in el) (el as HTMLInputElement).value = "";
        }
      },
      { capture: true },
    );
  }
  for (const el of found()) store.filled.add(el);
  if (field) store.filled.add(field);
}

/** How long reading a frame's origin may take; past it the origin counts as unreadable. */
const ORIGIN_READ_MS = 1000;

type OriginFrame = ReturnType<Page["frames"]>[number];

/** The origins of filled pages' frames, kept until the frame navigates (`VaultGuard.mark`). */
const filledOrigins = new WeakMap<OriginFrame, string>();

/** A filled page's frame's origin: read once, then kept until the frame navigates. */
async function filledOrigin(frame: OriginFrame): Promise<string | undefined> {
  const known = filledOrigins.get(frame);
  if (known !== undefined) return known;
  const origin = await securityOrigin(frame);
  if (origin !== undefined) filledOrigins.set(frame, origin);
  return origin;
}

/** A frame document's security origin ("null" when opaque), or undefined when it cannot be read. */
async function securityOrigin(frame: OriginFrame): Promise<string | undefined> {
  if (frame.isDetached()) return "null";
  const origin = await withinMs(
    frame.evaluate(() => self.origin, undefined, undefined, true),
    ORIGIN_READ_MS,
  ).catch(() => undefined);
  return typeof origin === "string" ? origin : undefined;
}

function withinMs<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
