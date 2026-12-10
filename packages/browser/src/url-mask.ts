import { randomBytes } from "node:crypto";
import { wordsOf } from "./sensitive.js";
import { credentialKey, tokenLike } from "./storage-mask.js";

/**
 * Credentials in the URLs the model reads. Signed-in web apps put session tokens, signatures and
 * one-time codes in the query or the fragment (`/app?session=...`, `#access_token=...`), in the
 * path (`/reset/<token>`, `/magic/<jwt>`) and in the user info (`https://user:password@host`), and
 * every tool that shows a URL (the tab list, a navigation's page URL, a snapshot's links, the
 * network list, an evaluate result) would hand them to the model, its logs and its transcript.
 *
 * In every URL of a text (with a scheme, a path starting with `/` that has a query or a fragment,
 * the target of a snapshot link's `/url:`, of an attribute or a JSON key that holds a URL or of a
 * CSS `url(...)`, relative or not, as written or escaped in JSON, or a relative target in quotes on
 * its own, as `getAttribute` returns it; a URL nested in a parameter is read `MAX_NESTING` deep):
 *
 * - a query or fragment parameter keeps its name and loses its value when the name reads like a
 *   credential (`token`, `session`, `sid`, `auth`, `sig`, `code`, `key`, `password`, ...
 *   as for cookies, `storage-mask.ts`) or the value looks random (a session identifier, a JWT, a
 *   signature), whatever its name. Short plain values stay readable (`page=2`, `lang=es`), and so
 *   do a record's UUID and a search box's words (`?id=<uuid>`, `?q=...`). A value that is itself
 *   a URL or a path with a query (`next=/home?token=...`, encoded or not) is read the same way;
 * - a path segment that looks random loses it (a UUID stays: it names a record);
 * - the password of the user info always goes.
 *
 * Each value gets a mark, `[masked:k3Xq9ZpL2w]`, the same every time it shows up; marks are
 * random, so a page cannot write one it was never shown. A masked URL the agent passes back as a
 * call's `url` gets its values again (`restore`), so it can open a link it read; the values never
 * reach the model. A value goes back only where turno itself showed it: the same site (scheme,
 * host and port, as the URL it was shown in names them) and the same place in the URL (the same
 * parameter name, inside the same parameter when nested, the same path segment, or the user
 * info). The site is bound when turno first masks the value, never learned later: not from a mark
 * a page wrote into its own text, and not from a page the value reached. A link without a host
 * (`/next?sig=...`, `dl?token=...`) binds no site, so its value never goes back: which site's text
 * it was read in cannot be told reliably (a page can change site, close or swap frames between
 * the read and the label upstream gives it), and the agent clicks such a link by its ref instead.
 * Anything else is an error, not a guess: a mark on another site, in another parameter or
 * segment, inside another value, or one this server never gave. As defense in depth, a mark inside
 * a URL embedded in the link (`?next=https://other/...`, `/\\other`, `http:other`, encoded or not)
 * that leads to a site the value was not shown on is refused too.
 * What this cannot see: a site the value was shown on that forwards that very parameter
 * elsewhere (an open redirect that copies its own query).
 */

/*
 * How a text is read for URLs. Every URL is made of the characters of a "piece": a run that ends
 * at a space, a quote, a bracket or a backslash. The text is cut into its pieces in one pass, and
 * each piece is read once, from its start, by `urlStartIn`: the URL it holds, if any, runs
 * from where it starts to the piece's end. What comes before a piece (an attribute and its `=`, a
 * JSON key, `/url:`, `url(`, a quote) is read back from the piece's start a bounded number of
 * characters, and a quoted value (a srcset) is read once from its opening quote to the next quote.
 * No pattern is tried again from each character of a run, so the time grows with the text's size
 * whatever the text holds; `url-mask-shapes.test.ts` checks it on generated shapes.
 */

/**
 * A piece of a text: a run of the characters a URL is made of. A JSON or script string can escape
 * some of them (`\/`, and `\u0026` for `&` as some encoders write it): those stay in the piece, and
 * the URL is read with them unescaped. Each time a string is quoted again its backslashes double,
 * and gain one when the encoder escapes `/` too: `\\/` as `browser_evaluate` returns a script's
 * JSON text (it quotes the string it returns), `\\\/` from such an encoder. Up to 15 backslashes:
 * four quotings at least, counting the one the result adds. Deeper, the escapes end the piece and
 * the URL is not read.
 */
const PIECE = /(?:[^\s"'<>\x60\\]|\\{1,15}\/|\\{1,15}u00(?:2[356bBfF]|3[aAdDfF]|40))+/g;
/** The escapes `PIECE` keeps in a piece, and the character each stands for. */
const ESCAPE = /\\{1,15}\/|\\{1,15}u00([0-9a-fA-F]{2})/g;
/** The letters after a backslash that escape a space in a JSON string (`\n`, `\t`): not a URL's. */
const SPACE_ESCAPES = new Set(["n", "r", "t", "b", "f"]);
/** The characters that end a quoted value, as `regionEnd` reads to them. */
const REGION_END = /["'<>\x60\\]/g;
const QUOTES = new Set(['"', "'", "`"]);
/** The most spaces read back between a place's parts (`href = "..."`). */
const MAX_SPACES = 8;
/** The most characters of an attribute or a JSON key name read back. */
const MAX_NAME = 60;
/**
 * An attribute that holds a URL: `href`, `src`, `action`, `formaction`, an `<object>`'s `data`,
 * `manifest`, `longdesc`, ..., and `data-*` ones named for a URL (`data-url`, `data-href`).
 */
const URL_ATTR =
  /^(?:href|src|action|formaction|poster|ping|cite|background|data|manifest|longdesc|data-[\w-]{0,40}(?:url|uri|link|href|src))$/i;
/** A `srcset`, or a preload link's `imagesrcset`: its whole value, whose entries part at commas. */
const SRCSET_ATTR = /^(?:image)?srcset$/i;
/** A JSON key named for a URL, in any case and spelling (`href`, `downloadUrl`, `next_url`, `imageSrc`). */
const URL_KEY = /^[\w-]{0,40}(?:url|uri|href|src|link)$/i;
/** A srcset entry's URL, and its width or density descriptor. */
const SRCSET_URL = String.raw`[^\s,]+`;
const SRCSET_DESC = String.raw`\s{1,8}\d+(?:\.\d+)?[wx]`;
const SRCSET_NEXT = String.raw`\s{0,8},\s{0,8}${SRCSET_URL}(?:${SRCSET_DESC})?`;
/** A quoted srcset whose first entry has a descriptor (`"a.png?sig=... 1x, b.png?sig=... 2x"`). */
const SRCSET_DESCRIBED = new RegExp(`^${SRCSET_URL}${SRCSET_DESC}(?:${SRCSET_NEXT})*$`);
/** Two or more entries, with or without descriptors (`"a.png?sig=..., b.png?sig=... 2x"`). */
const SRCSET_LIST = new RegExp(`^${SRCSET_URL}(?:${SRCSET_DESC})?(?:${SRCSET_NEXT})+$`);
/** A query or fragment parameter: `?` or `#`, a name, `=`. */
const HAS_PARAM = /[?#][^\s,=?#]+=/;
/** What a place is: where its URL starts, or a srcset's quoted value. */
type Place = "target" | "srcset";

function isWordCode(c: number): boolean {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
}
function isLetterCode(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
}
/** A character of a scheme: a letter, a digit, `+`, `.` or `-`. */
function isSchemeCode(c: number): boolean {
  return isLetterCode(c) || (c >= 48 && c <= 57) || c === 43 || c === 46 || c === 45;
}
/** Before a path from the site's root, a character that makes it one: not a word's, `/`, `:`, `.` or `-`. */
function opensRootPath(c: number): boolean {
  return !isWordCode(c) && c !== 47 && c !== 58 && c !== 46 && c !== 45;
}

/** `at`, moved back over up to `MAX_SPACES` spaces and tabs. */
function backOverSpaces(t: string, at: number): number {
  let j = at;
  while (j > 0 && at - j < MAX_SPACES && (t[j - 1] === " " || t[j - 1] === "\t")) j--;
  return j;
}

/** `at`, moved back over a quote and the backslash that escapes it in JSON (`\"`), or -1 without one. */
function backOverQuote(t: string, at: number): number {
  if (at <= 0 || !QUOTES.has(t[at - 1] ?? "")) return -1;
  return at - 1 > 0 && t[at - 2] === "\\" ? at - 2 : at - 1;
}

/** True when `t` has a quote at `at`, as written or escaped in JSON. */
function quoteAt(t: string, at: number): boolean {
  return QUOTES.has(t[at] ?? "") || (t[at] === "\\" && QUOTES.has(t[at + 1] ?? ""));
}

/**
 * The attribute named just before `at` (`href` in `<a href`), read back over a name's characters,
 * `MAX_NAME` at most: "srcset", "url" for one that holds a URL, or undefined. As a name it starts
 * the word or follows a `-` (`my-href` holds `href`).
 */
function attributeBefore(t: string, at: number): "srcset" | "url" | undefined {
  let start = at;
  while (start > 0 && at - start < MAX_NAME && (isWordCode(t.charCodeAt(start - 1)) || t[start - 1] === "-")) start--;
  const whole = start === 0 || !(isWordCode(t.charCodeAt(start - 1)) || t[start - 1] === "-");
  for (let p = start; p < at; p++) {
    if (!(p === start ? whole : t[p - 1] === "-")) continue;
    const name = t.slice(p, at);
    if (SRCSET_ATTR.test(name)) return "srcset";
    if (URL_ATTR.test(name)) return "url";
  }
  return undefined;
}

/**
 * What ends just before `at`, where a URL would start: an attribute that holds one and its `=`
 * (`href="`, `src = '`, `href=\"` in an escaped string, `data-url=`), a JSON key named for one
 * (`"downloadUrl": "`), a snapshot link's `/url:`, a CSS `url(`; or a srcset's `srcset="`. Read
 * back a bounded number of characters.
 */
function placeBefore(t: string, at: number): Place | undefined {
  const inside = backOverSpaces(t, at);
  const quoted = backOverQuote(t, inside);
  const j = backOverSpaces(t, quoted < 0 ? inside : quoted);
  const c = t[j - 1];
  if (c === "=") {
    const attribute = attributeBefore(t, backOverSpaces(t, j - 1));
    if (attribute === "srcset") return quoted < 0 ? undefined : "srcset";
    return attribute === "url" ? "target" : undefined;
  }
  if (c === ":") {
    if (t.slice(Math.max(0, j - 5), j - 1).toLowerCase() === "/url") return "target";
    if (quoted < 0) return undefined;
    const close = backOverQuote(t, backOverSpaces(t, j - 1));
    if (close < 0) return undefined;
    let start = close;
    while (start > 0 && close - start < MAX_NAME && (isWordCode(t.charCodeAt(start - 1)) || t[start - 1] === "-"))
      start--;
    return QUOTES.has(t[start - 1] ?? "") && URL_KEY.test(t.slice(start, close)) ? "target" : undefined;
  }
  if (c === "(") {
    const u = j - 1;
    if (u < 3 || t.slice(u - 3, u).toLowerCase() !== "url") return undefined;
    return u === 3 || !isWordCode(t.charCodeAt(u - 4)) ? "target" : undefined;
  }
  return undefined;
}

/** Where a quoted value that starts at `at` ends: at the next quote, bracket or backslash. */
function regionEnd(t: string, at: number): number {
  REGION_END.lastIndex = at;
  return REGION_END.exec(t)?.index ?? t.length;
}

/**
 * A relative target in quotes on its own that cannot be a word of prose: one that starts with
 * `./` or `../`, one that starts with a `?` or `#` parameter (`"?token=..."`), or one with a `?`
 * or `#` parameter that ends at the quote (`"dl?token=..."`).
 */
function quotedRelative(piece: string, endsAtQuote: boolean): boolean {
  if (piece.startsWith("./") || piece.startsWith("../")) return true;
  if ((piece[0] === "?" || piece[0] === "#") && piece.includes("=")) return true;
  if (!endsAtQuote) return false;
  const q = piece.search(/[?#]/);
  return q >= 0 && piece.indexOf("=", q + 1) > q;
}

/**
 * A quoted value that is a srcset, as `getAttribute('srcset')` returns it: entries parted by
 * commas, the first with a width or density descriptor, or two or more entries, with or without
 * one, when one of them has a `?` or `#` parameter (an entry without one is `1x`).
 */
function quotedSrcset(value: string): boolean {
  return SRCSET_DESCRIBED.test(value) || (HAS_PARAM.test(value) && SRCSET_LIST.test(value));
}

/**
 * Where the URL of a piece (`t` from `s` to `e`) starts, the first that does: a URL with a scheme
 * (`https://...`; the scheme, of any length, starts at the first letter of the run of scheme
 * characters before `://`), a snapshot link's target after `/url:`, a path from the site's root with a query or a fragment (a `/` after anything
 * but a word's character, `/`, `:`, `.` or `-`, with a `?` or `#` after it in the piece), or the
 * target of a place written inside the piece (`href=...`, `url(...`, `/url:...`).
 */
function urlStartIn(t: string, s: number, e: number): number | undefined {
  // The last `?` or `#` with something after it: a question or an empty fragment can end the piece.
  let lastParam = -1;
  for (let i = e - 2; i >= s; i--)
    if (t[i] === "?" || t[i] === "#") {
      lastParam = i;
      break;
    }
  for (let i = s; i < e; i++) {
    const c = t.charCodeAt(i);
    // A slash, or one escaped in a string (`\/`), which is read as one character and, as a
    // backslash ends a piece, can open a path whatever comes before it.
    let slash = i;
    while (t[slash] === "\\" && slash < e) slash++;
    const escaped = slash > i && t[slash] === "/";
    if (c === 47 /* / */ || escaped) {
      if (!escaped && i + 5 < e && t.slice(i, i + 5).toLowerCase() === "/url:") return i + 5;
      if (i < lastParam && (escaped || i === s || opensRootPath(t.charCodeAt(i - 1)))) return i;
      if (escaped) i = slash;
    } else if (c === 58 /* : */) {
      // `//`, each slash maybe escaped, at any level (`\/\/`, `\\/\\/`).
      let after = i + 1;
      for (let n = 0; n < 2 && after > 0; n++) {
        while (t[after] === "\\" && after < e) after++;
        after = t[after] === "/" ? after + 1 : -1;
      }
      if (after > 0 && after < e) {
        let run = i;
        while (run > s && isSchemeCode(t.charCodeAt(run - 1))) run--;
        while (run < i && !isLetterCode(t.charCodeAt(run))) run++;
        if (run < i) return run;
      }
      if (i + 1 < e && placeBefore(t, i + 1) === "target") return i + 1;
    } else if ((c === 61 /* = */ || c === 40) /* ( */ && i + 1 < e && placeBefore(t, i + 1) === "target") {
      return i + 1;
    }
  }
  return undefined;
}

/** How deep a URL inside a value inside a URL is read; past it, the rest is masked whole. */
const MAX_NESTING = 8;
/** `name=value` after `?`, `&`, `;` or `#` (a fragment can hold a route with its own query). */
const PARAM = /([?&;#])([^=&;#?\s]{1,100})=([^&;#\s]*)/g;
/** The same inside an encoded value (`redirect_uri=https%3A%2F%2Fa%2Fcb%3Ftoken%3D...`). */
const ENC_PARAM = /(%3F|%26|%23|%3B)((?:(?!%3D|%26|%23|%3B)[^&;#?\s=]){1,100})%3D((?:(?!%26|%23|%3B)[^&;#\s])*)/gi;
/**
 * What ends a URL in prose, markdown or escaped JSON rather than belonging to the last value. Read
 * back from the URL's end one character at a time: a pattern ending in `$` would be tried again
 * from each character of a long run of them.
 */
const TRAILING = new Set([")", ".", ",", "'", '"', "\\"]);
/** A mark this module writes, as written or URL encoded. */
const MARK = /\[masked:([\w-]+)\]|%5Bmasked%3A([\w-]+)%5D/gi;
const IS_MARK = /^(\[masked:[\w-]+\]|%5Bmasked%3A[\w-]+%5D)$/i;
/** A UUID as written (8-4-4-4-12 hex): it names a record, it does not sign anyone in. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `scheme://` and an authority with user info. */
const USERINFO = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#@\s:]*):([^/?#@\s]*)@/i;

/** Last words of names about a credential that do not hold one (`token_type`, `redirect_uri`). */
const ABOUT = new Set(["endpoint", "uri", "url", "type", "expires", "expiry", "expiration", "in", "name", "hint"]);
/** Names of what a person typed to search: their words are not a credential, however they look. */
const SEARCH = new Set(["q", "query", "search", "s", "keyword", "keywords", "term", "terms"]);

/** Most values kept for marks at once; the oldest go first. */
const MAX_VALUES = 4096;

/**
 * `value` with each run of `%XX` escapes decoded, never throwing: a stray `%` stays as it is, and
 * a run that is not UTF-8 (`%FF`) decodes byte by byte, so what follows is still read.
 */
function percentDecoded(value: string): string {
  return value.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
    }
  });
}

function decoded(value: string): string {
  return percentDecoded(value.replace(/\+/g, " "));
}

/** True when a parameter's name reads like a credential. */
function credentialName(name: string): boolean {
  const plain = decoded(name);
  return !ABOUT.has(wordsOf(plain).at(-1) ?? "") && credentialKey(plain);
}

/** True when a value looks random enough to be a credential, whatever it is called. */
function randomValue(value: string): boolean {
  const plain = decoded(value);
  return !UUID.test(plain) && tokenLike(value);
}

/**
 * Whether a value is empty or already hidden: a mark of this module or another rule's
 * (`[redacted]`). A mark found written in a text teaches no site: the page may have written it
 * there, so only a value turno itself masks binds one.
 */
function hidden(value: string): boolean {
  return !value || IS_MARK.test(value) || value.startsWith("[") || /^%5B/i.test(value);
}

/** `scheme://host:port` of an absolute URL, or undefined. */
function originOf(url: string): string | undefined {
  try {
    const u = new URL(url);
    return u.origin === "null" ? undefined : u.origin;
  } catch {
    return undefined;
  }
}

/** A place of `Marked`, as an error names it. */
function described(place: string): string {
  if (place === "userinfo") return "the password of the user info";
  if (place.startsWith("path:")) return `path segment ${place.slice(5)}`;
  return `parameter ${place.slice(6).split(">").reverse().join(" inside ")}`;
}

/** A new mark's id: 60 random bits, so a page cannot guess one it was never shown. */
function randomMarkId(): string {
  return randomBytes(8).toString("base64url").slice(0, 10);
}

/** `value` decoded up to three times (a URL inside a parameter is often encoded twice). */
function unwrapped(value: string): string {
  let out = value;
  for (let i = 0; i < 3; i++) {
    const next = decoded(out);
    if (next === out) break;
    out = next;
  }
  return out;
}

/**
 * Where a URL can start inside another: `//`, a scheme and `//`, or a web scheme without them
 * (`http:other.example` is `http://other.example/` to a browser on an https page).
 */
const EMBEDDED_URL = /(?=(?:[a-z][a-z0-9+.-]{0,31}:)?\/\/|(?:https?|wss?|ftp):)/gi;

/**
 * The path, query and fragment of a URL as a browser would read a URL embedded in them:
 * percent-decoded (up to three times), with tabs and line breaks gone and a backslash as a slash.
 */
function normalizedTail(tail: string): string {
  return unwrapped(tail)
    .replace(/[\t\n\r]/g, "")
    .replace(/\\/g, "/");
}

/**
 * A mark's value, the site it was first masked on, and the places on that site where turno showed
 * it (`param:token`, `param:next>token`, `path:2`, `userinfo`).
 */
interface Marked {
  value: string;
  origin?: string;
  places: Set<string>;
}

export class UrlMask {
  private readonly marks = new Map<string, string>();
  private readonly values = new Map<string, Marked>();

  /**
   * @param seen called with each new credential value, so the caller can hide it outside URLs
   *   too (in a page's text, an evaluate result). A random value under a name that is not a
   *   credential's stays inside URLs.
   * @param markId a new mark's id; random unless a test sets it.
   */
  constructor(
    private readonly seen?: (value: string, mark: string) => void,
    private readonly markId: () => string = randomMarkId,
  ) {}

  /**
   * `text` with the credentials of every URL in it replaced by their marks, each bound to the site
   * its URL names; a path without a host binds none.
   */
  text(text: string): string {
    if (!text || !/[?#@/]/.test(text)) return text;
    let out = "";
    let done = 0;
    PIECE.lastIndex = 0;
    for (let m = PIECE.exec(text); m; m = PIECE.exec(text)) {
      const e = m.index + m[0].length;
      // After `\n` or `\t` in a string, at any level (`\\n`), the letter is the escape's, not the URL's.
      const escapedSpace = text[m.index - 1] === "\\" && SPACE_ESCAPES.has(m[0][0] ?? "");
      const s = escapedSpace && m[0].length > 1 ? m.index + 1 : m.index;
      const place = placeBefore(text, s);
      const quoted = backOverQuote(text, s) >= 0;
      // A srcset, or a quoted value that reads as one: each entry's URL, read once to the quote.
      if (place === "srcset" || (quoted && place === undefined)) {
        const end = regionEnd(text, s);
        const value = text.slice(s, end);
        if (place === "srcset" || (quoteAt(text, end) && quotedSrcset(value))) {
          out += text.slice(done, s) + this.srcset(value);
          done = end;
          PIECE.lastIndex = end;
          continue;
        }
      }
      const start =
        place === "target" || (quoted && quotedRelative(text.slice(s, e), quoteAt(text, e)))
          ? s
          : urlStartIn(text, s, e);
      if (start === undefined) continue;
      out += text.slice(done, start) + this.one(text.slice(start, e));
      done = e;
    }
    return out + text.slice(done);
  }

  /** A srcset's value: the first word of each entry is its URL; a descriptor follows a space. */
  private srcset(value: string): string {
    let out = "";
    let done = 0;
    let url = true;
    for (const word of value.matchAll(/[^\s,]+/g)) {
      const gap = value.slice(done, word.index);
      if (gap.includes(",")) url = true;
      out += gap + (url ? this.one(word[0]) : word[0]);
      url = false;
      done = word.index + word[0].length;
    }
    return out + value.slice(done);
  }

  /**
   * One URL as found in a text, with what ends it in prose kept outside it. A URL escaped in a
   * string (`https:\/\/a\/p?x=1\u0026token=...`) is read unescaped, and shown unescaped when
   * something in it is masked: the same string to JSON and to a script.
   */
  private one(match: string): string {
    if (!match.includes("\\")) return this.plain(match);
    const unescaped = match.replace(ESCAPE, (_: string, hex?: string) =>
      hex === undefined ? "/" : String.fromCharCode(Number.parseInt(hex, 16)),
    );
    const masked = this.plain(unescaped);
    return masked === unescaped ? match : masked;
  }

  private plain(match: string): string {
    let end = match.length;
    while (end > 0 && TRAILING.has(match.charAt(end - 1))) end--;
    const trail = match.slice(end);
    const url = match.slice(0, end);
    // Only a URL that names its host binds a site: `http:host/x` is relative to its page in Chrome.
    const site = /^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? originOf(url) : undefined;
    return this.url(url, site) + trail;
  }

  /** One URL with its credentials masked; `site` is where restoring them is allowed. */
  private url(url: string, site: string | undefined): string {
    const cut = url.search(/[?#]/);
    let head = cut < 0 ? url : url.slice(0, cut);
    const rest = cut < 0 ? "" : url.slice(cut);
    head = head.replace(USERINFO, (all, scheme: string, user: string, password: string) =>
      hidden(password) ? all : `${scheme}${user}:${this.markOf(password, site, "userinfo", true)}@`,
    );
    // Path segments, after the authority of an absolute URL.
    const pathAt = /^[a-z][a-z0-9+.-]*:\/\/[^/]*/i.exec(head)?.[0].length ?? 0;
    const path = head
      .slice(pathAt)
      .split("/")
      .map((segment, i) => {
        const [part = "", ...params] = segment.split(";");
        // A file name with a hash in it (`app-8f3K9dL2.js`) is a build's, not a credential.
        const file = /\.[a-z0-9]{1,5}$/i.test(part);
        const masked =
          !hidden(part) && !file && part.length >= 16 && randomValue(part)
            ? this.markOf(part, site, `path:${i}`, true)
            : part;
        return [masked, ...params].join(";");
      })
      .join("/");
    head = head.slice(0, pathAt) + path;
    return (head + rest).replace(PARAM, (all, lead: string, name: string, value: string) =>
      this.param(all, lead, name, value, site, false, "", 0),
    );
  }

  /** A `name=value` pair, masked when it holds a credential; a value that is a URL is read too. */
  private param(
    all: string,
    lead: string,
    name: string,
    value: string,
    site: string | undefined,
    enc: boolean,
    within: string,
    depth: number,
  ): string {
    if (hidden(value)) return all;
    const eq = enc ? "%3D" : "=";
    const place = `${within}${decoded(name)}`;
    const credential = credentialName(name);
    const nested = (!enc && /[?#]/.test(value)) || /%3F|%23/i.test(value);
    // Past the depth a value is read to, what is left goes whole (closed, not open).
    if (nested && depth >= MAX_NESTING)
      return `${lead}${name}${eq}${this.markOf(value, site, `param:${place}`, false, enc)}`;
    const inside = (v: string) => {
      const inner = `${place}>`;
      let out = v;
      if (!enc && /[?#]/.test(out))
        out = out.replace(PARAM, (a, l: string, n: string, x: string) =>
          this.param(a, l, n, x, site, false, inner, depth + 1),
        );
      if (/%3F|%23/i.test(out))
        out = out.replace(ENC_PARAM, (a, l: string, n: string, x: string) =>
          this.param(a, l, n, x, site, true, inner, depth + 1),
        );
      return out;
    };
    if (credential || (!SEARCH.has(decoded(name).toLowerCase()) && randomValue(value))) {
      // A value masked whole that holds a URL with a credential in it (`next=%2Fcb%3Ftoken%3D...`):
      // that credential is learned too, so it is hidden wherever else it shows up.
      if (nested) inside(value);
      return `${lead}${name}${eq}${this.markOf(value, site, `param:${place}`, credential, enc)}`;
    }
    // A URL or a path with a query inside the value, as written or encoded.
    return nested ? `${lead}${name}${eq}${inside(value)}` : all;
  }

  /**
   * `url` with the marks this mask gave put back to their values, each only into the place it was
   * shown in (`Marked`). Throws, naming the mark, for a mark never given, shown on another site,
   * or found anywhere else in `url`.
   */
  restore(url: string): string {
    if (url.search(MARK) < 0) return url;
    const target = originOf(url);
    this.nestedTargets(url);
    const cut = url.search(/[?#]/);
    let head = cut < 0 ? url : url.slice(0, cut);
    const rest = cut < 0 ? "" : url.slice(cut);
    const put = (value: string, place: string) =>
      IS_MARK.test(value) ? this.valueAt(value, place, target, url) : value;
    head = head.replace(
      USERINFO,
      (_, scheme: string, user: string, password: string) => `${scheme}${user}:${put(password, "userinfo")}@`,
    );
    const pathAt = /^[a-z][a-z0-9+.-]*:\/\/[^/]*/i.exec(head)?.[0].length ?? 0;
    const path = head
      .slice(pathAt)
      .split("/")
      .map((segment, i) => {
        const [part = "", ...params] = segment.split(";");
        return [put(part, `path:${i}`), ...params].join(";");
      })
      .join("/");
    // As deep as `text` reads; a mark deeper than that is left, and is refused below.
    const params = (text: string, pattern: RegExp, enc: boolean, within: string, depth: number): string =>
      text.replace(pattern, (_, lead: string, name: string, value: string) => {
        const eq = enc ? "%3D" : "=";
        const place = `${within}${decoded(name)}`;
        if (IS_MARK.test(value)) return `${lead}${name}${eq}${put(value, `param:${place}`)}`;
        let out = value;
        if (depth < MAX_NESTING) {
          if (!enc && /[?#]/.test(out)) out = params(out, PARAM, false, `${place}>`, depth + 1);
          if (/%3F|%23/i.test(out)) out = params(out, ENC_PARAM, true, `${place}>`, depth + 1);
        }
        return `${lead}${name}${eq}${out}`;
      });
    const restored = params(head.slice(0, pathAt) + path + rest, PARAM, false, "", 0);
    const left = MARK.exec(restored);
    MARK.lastIndex = 0;
    if (left)
      throw new Error(
        `${left[0]} sits in ${JSON.stringify(url)} where turno never showed it (inside another value, or in a place a page wrote): a masked value is only put back where it was shown.`,
      );
    return restored;
  }

  /** The value of `mark`, when it was shown at `place` on `target`; throws otherwise. */
  private valueAt(written: string, place: string, target: string | undefined, url: string): string {
    const m = new RegExp(MARK.source, "i").exec(written)!;
    const known = this.values.get(`[masked:${m[1] ?? m[2]}]`);
    if (!known)
      throw new Error(
        `${written} in ${JSON.stringify(url)} is not a value this browser masked (or it was forgotten): open the link from the page again.`,
      );
    if (known.origin === undefined)
      throw new Error(
        `${written} was shown in a link without a host (a relative link), and turno never puts such a value back into a URL: click the link by its ref instead, or use an absolute URL a page showed for it.`,
      );
    if (!target || known.origin !== target)
      throw new Error(
        `${written} was shown on ${known.origin}, not on ${target ?? "this URL"}: a masked value is only put back into a URL of a site it came from.`,
      );
    if (!known.places.has(place))
      throw new Error(
        `${written} was shown in ${[...known.places].map(described).join(", ")} of ${target}, not in ${described(place)}: a masked value is only put back where it was shown.`,
      );
    return known.value;
  }

  /**
   * Throws when a mark sits inside a URL embedded in `url` (in a parameter or in the path,
   * encoded or not) that leads to a site the mark's value was not shown on: an open redirect of
   * the value's own site would send it there. Each place a URL can start (`//`, or a scheme and
   * `//`) is read the way a browser reads a `Location`: percent-decoded, without tabs and line
   * breaks, with a backslash as a slash (`/\\evil`, `\\\\evil`, `%09//evil`), resolved against
   * `url` by the WHATWG URL parser.
   */
  private nestedTargets(url: string): void {
    const authority = /^[a-z][a-z0-9+.-]*:\/\/[^/?#\\]*/i.exec(url)?.[0].length ?? 0;
    const tail = normalizedTail(url.slice(authority));
    if (tail.search(MARK) < 0) return;
    for (const start of tail.matchAll(EMBEDDED_URL)) {
      const candidate = tail.slice(start.index);
      if (candidate.search(MARK) < 0) continue;
      let site: string;
      try {
        site = new URL(candidate, url).origin;
      } catch {
        continue;
      }
      // Not a web URL (`mailto:`, a word followed by a colon): a browser does not go there.
      if (site === "null") continue;
      for (const m of candidate.matchAll(MARK)) {
        const known = this.values.get(`[masked:${m[1] ?? m[2]}]`);
        if (known && known.origin !== site)
          throw new Error(
            `${m[0]} sits in a link to ${site} inside ${JSON.stringify(url)}, and was shown on ${known.origin ?? "no known site"}: a masked value is not handed to a page that would send it to another site.`,
          );
      }
    }
  }

  private markOf(value: string, site: string | undefined, place: string, credential: boolean, enc = false): string {
    let mark = this.marks.get(value);
    if (mark) {
      // Seen again: it moves to the end, so the values still in use are the last to go.
      this.marks.delete(value);
      this.marks.set(value, mark);
    } else {
      do mark = `[masked:${this.markId()}]`;
      while (this.values.has(mark));
      this.marks.set(value, mark);
      this.values.set(mark, { value, places: new Set() });
      for (const [old, oldMark] of this.marks) {
        if (this.marks.size <= MAX_VALUES) break;
        this.marks.delete(old);
        this.values.delete(oldMark);
      }
      const plain = decoded(value);
      if (credential && tokenLike(plain)) this.seen?.(plain, mark);
    }
    // The site is bound once, the first time turno masks the value in a URL that names its host (a
    // link without a host binds none, ever: see the top of this file). A URL of another site that
    // holds it later (the page a restored link led to, say) teaches nothing, or a value sent to a
    // site once by any trick would go back there freely from then on. On its own site, each
    // place turno shows it in is one it may go back to.
    const known = this.values.get(mark)!;
    if (site && known.origin === undefined) known.origin = site;
    if (site && known.origin === site) known.places.add(place);
    return enc ? encodeURIComponent(mark) : mark;
  }
}
