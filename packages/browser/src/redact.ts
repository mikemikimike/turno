import type { Page } from "patchright-core";
import type { ToolResult } from "./upstream.js";
import { UrlMask } from "./url-mask.js";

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
  /**
   * A name (a user name, a field that is not a secret): matched as a whole word in any case, so
   * "admin" hides "the admin team" and leaves "administrator" alone. Undefined: matched anywhere,
   * as typed (a password, a key, a code).
   */
  words?: RegExp[];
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

/**
 * Where a name starts: after the start of the text, a character that is not a letter or a digit,
 * or an escape that ends in one: a percent escape (`%2F`, and `%252F` encoded twice, as in
 * `?next=%2Fusers%2Fjsmith`), or a JSON or JavaScript escape (`\n`, `\u0022`). Without the
 * escapes, the name right after one would read as the end of a longer word and stay in clear.
 */
const WORD_START = String.raw`(?<=^|[^\p{L}\p{N}]|%(?:25)?[0-9A-Fa-f]{2}|\\[bfnrtv0]|\\u[0-9A-Fa-f]{4}|\\x[0-9A-Fa-f]{2})`;
/** Where a name ends: an escape after it starts with `%` or `\`, which this already takes. */
const WORD_END = String.raw`(?![\p{L}\p{N}])`;

function escapeRegExp(v: string): string {
  return v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
  /** Credentials in the query and fragment of URLs (`url-mask.ts`): masked in every text. */
  private readonly urls: UrlMask;

  /** @param options.markId a new URL mark's id (`url-mask.ts`); random unless a test sets it. */
  constructor(options: { markId?: () => string } = {}) {
    this.urls = new UrlMask((value, mark) => this.addMasked(value, mark), options.markId);
  }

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
   * Redact a name from now on, shown as `[vault: <label>]`: a user name, or a vault field that is
   * not a secret. It is hidden where it stands as a whole word (not inside a longer word or
   * number), in any case, since a page writes a user name as it likes.
   */
  addName(value: string, label: string): void {
    if (value.trim().length < MIN_LENGTH) return;
    const known = this.entries.get(value);
    if (known && !known.words && !this.fields.has(value) && !this.masked.has(value)) return;
    this.fields.delete(value);
    this.masked.delete(value);
    const variants = variantsOf(value.trim());
    this.entries.set(value, {
      label,
      variants,
      words: variants.map((v) => new RegExp(`${WORD_START}${escapeRegExp(v)}${WORD_END}`, "giu")),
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
      const hit = e.words
        ? e.words.some((w) => {
            w.lastIndex = 0;
            return w.test(text);
          })
        : e.variants.some((v) => text.includes(v));
      if (hit) found.add(e.label);
    }
    return [...found];
  }

  /**
   * A URL the agent passes to a call, with the URL credentials it was shown masked put back.
   * Throws for a mark this server never gave or a value shown on another site.
   */
  restoreUrl(url: string): string {
    return this.urls.restore(url);
  }

  text(text: string, now: number = Date.now()): string {
    if (!text) return text;
    // The vault's own values first, so one inside a URL reads as the vault value it is.
    if (!this.entries.size) return this.urls.text(text);
    type Pair = [string, string, RegExp | undefined];
    const first: Pair[] = [];
    const later: Pair[] = [];
    for (const [value, e] of this.entries) {
      if (e.until !== undefined && now > e.until) {
        this.entries.delete(value);
        this.fields.delete(value);
        this.masked.delete(value);
        continue;
      }
      for (const [i, v] of e.variants.entries())
        (this.masked.has(value) ? later : first).push([v, e.mark ?? `[vault: ${e.label}]`, e.words?.[i]]);
    }
    // Longest first, so a value inside another value's encoding is handled by the longer one.
    // An entry with words (a vault username) is replaced only as a whole word.
    const longest = (a: Pair, b: Pair) => b[0].length - a[0].length;
    const replace = (from: string, list: Pair[]) => {
      let out = from;
      for (const [v, mark, word] of list.sort(longest)) {
        if (word) out = out.replace(word, () => mark);
        else if (out.includes(v)) out = out.split(v).join(mark);
      }
      return out;
    };
    // A vault mark has a space in it (`[vault: <label>]`), and a URL ends at a space: the vault
    // values first take a stand-in without one, which the URL mask reads as already hidden and not
    // random, so the rest of a URL around one is still read; the marks go in after. A page that
    // writes a stand-in itself only gets a mark's label in its place, never a value.
    const marks = [...new Set(first.map(([, mark]) => mark))];
    const standIn = (i: number) => `[\u{E000}vault-${i}]`;
    const held = first.map(([v, mark, word]): Pair => [v, standIn(marks.indexOf(mark)), word]);
    let out = this.urls.text(replace(text, held));
    for (const [i, mark] of marks.entries()) out = out.split(standIn(i)).join(mark);
    // Cookie, storage and URL values after the URLs: a URL that holds one is masked as a URL, so
    // its mark learns the URL's site; only what is left outside URLs takes the plain mark.
    return replace(out, later);
  }

  /** A tool result with every text part (and any string in structured content) redacted. */
  result(result: ToolResult, now: number = Date.now()): ToolResult {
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

/** Stock tools that run arbitrary script in a page, refused on a page that holds vault values. */
export const SCRIPT_TOOLS: ReadonlySet<string> = new Set(["browser_evaluate", "browser_run_code_unsafe"]);

/**
 * The pages `browser_login` filled, until their main frame navigates (a submitted form, a new
 * URL) or they close. While a page is held, the host refuses `SCRIPT_TOOLS` on it: reading a
 * password field's value back through a script is one line, and a script can encode it past
 * any redaction.
 */
export class VaultGuard {
  private readonly pages = new WeakSet<Page>();

  mark(page: Page): void {
    if (this.pages.has(page)) return;
    this.pages.add(page);
    const release = () => {
      this.pages.delete(page);
      page.off("framenavigated", onNavigated);
    };
    const onNavigated = (frame: unknown) => {
      if (frame === page.mainFrame()) release();
    };
    page.on("framenavigated", onNavigated);
    page.once("close", release);
  }

  holds(page: Page | undefined): boolean {
    return !!page && this.pages.has(page);
  }
}
