import { describe, expect, it } from "vitest";
import { UrlMask } from "../src/url-mask.js";

/**
 * Generated shapes, so a pattern that reads a run of text again from each of its characters, or
 * a URL the scanner does not see, shows up without someone thinking of that exact text first.
 *
 * Every generated URL is checked. The time check runs on a fixed sample of the generated texts
 * (the shapes that were slow before, the random ones, and a seeded draw of the rest), since a
 * test of time on a shared machine is noisy; `TURNO_SLOW_TESTS=1` runs it on all of them, about
 * 20 seconds here.
 */

/** Every ASCII punctuation character. */
const PUNCT = [..."!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~"];
/** A few letters that are not ASCII, and a no-break space. */
const UNICODE = ["é", "日", "\u00a0", "ß", "😀"];

/** A small seeded generator, so a failure names a shape that fails again. */
function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Units a text repeats: each punctuation character in and around slashes, queries and quotes. */
function units(): string[] {
  const out = new Set<string>();
  for (const c of [...PUNCT, ...UNICODE])
    for (const u of [c, `${c}/`, `/${c}`, `${c}/a`, `${c}${c}/`, `"${c}?`, `?${c}=`, `x/${c}/p?a=`, `abcd${c}:`])
      out.add(u);
  return [...out];
}

/** Units that look like the parts of a URL, a place that holds one, or a srcset. */
const PARTS = [
  "a/(",
  "?=&",
  "%2",
  "%3F",
  "a:/",
  "a://",
  "~/",
  "%/",
  "~(/",
  "href=",
  "/url:",
  "url(",
  '"a":"',
  '\\"',
  "\"'`",
  "a.png?s=1 1x, ",
  "a.png?s=1,",
  '"a, b?c=1',
  "ab+c.d-e:/",
  "a1://",
  "/p?a=1 ",
  'srcset="',
  ': "',
  "\\/",
  "\\u0026",
  "\\n/",
  "a\\/b?",
];

/** Texts of a given size: a unit repeated alone, or a URL part repeated in a URL, after one, in quotes. */
function shapes(): [string, (bytes: number) => string][] {
  const out: [string, (bytes: number) => string][] = [];
  const fill = (unit: string, bytes: number) => unit.repeat(Math.ceil(bytes / unit.length)).slice(0, bytes);
  for (const u of units()) out.push([JSON.stringify(u), (n) => fill(u, n)]);
  for (const u of [...PUNCT, ...UNICODE, ...PARTS]) {
    out.push([JSON.stringify(u), (n) => fill(u, n)]);
    out.push([`https://example.com/ ${JSON.stringify(u)}...`, (n) => `https://example.com/${fill(u, n)}`]);
    out.push([`/p?a=1 ${JSON.stringify(u)}...`, (n) => `/p?a=1${fill(u, n)}`]);
    out.push([`" ${JSON.stringify(u)}... "`, (n) => `"${fill(u, n)}"`]);
  }
  const alphabets = ["/~%(a.:-", "/?#=&a", "\"'` ,/?=", "a:/.-+1", "/日é?=a", '\\"/?=a '];
  for (const [k, alphabet] of alphabets.entries())
    out.push([
      `random over ${JSON.stringify(alphabet)}`,
      (n) => {
        const next = random(k + 1);
        let s = "";
        while (s.length < n) s += alphabet[Math.floor(next() * alphabet.length)];
        return s;
      },
    ]);
  return out;
}

/** Shapes that were read again from each character by an earlier version, always timed. */
const ALWAYS = new Set(
  ["~/", "%/", "(/", "+/", ",/", "/p?a=1 ", '"a, b?c=1', "\\/", "\\u0026", "\\n/", "a\\/b?"].map((u) =>
    JSON.stringify(u),
  ),
);
/** How many of the other shapes are timed, unless `TURNO_SLOW_TESTS=1`. */
const SAMPLE = 60;

/** The shapes to time: all of them with `TURNO_SLOW_TESTS=1`, otherwise a fixed sample. */
function timed(): [string, (bytes: number) => string][] {
  const all = shapes();
  if (process.env.TURNO_SLOW_TESTS === "1") return all;
  const keep = all.filter(([name]) => ALWAYS.has(name) || name.startsWith("random over"));
  const missing = [...ALWAYS].filter((n) => !keep.some(([name]) => name === n));
  if (missing.length) throw new Error(`shapes to time always that are not generated: ${missing.join(", ")}`);
  const rest = all.filter((s) => !keep.includes(s));
  const next = random(2026);
  for (let k = 0; k < SAMPLE && rest.length; k++) keep.push(...rest.splice(Math.floor(next() * rest.length), 1));
  return keep;
}

describe("URL masking on generated text", () => {
  it("takes time in proportion to the text, whatever the text repeats", { timeout: 600_000 }, () => {
    const mask = new UrlMask();
    const time = (text: string) => {
      const t = performance.now();
      mask.text(text);
      return performance.now() - t;
    };
    const slow: string[] = [];
    for (const [name, shape] of timed()) {
      const small = Math.min(...[0, 1, 2, 3].map(() => time(shape(50_000))));
      // Sixteen times the text: about sixteen times the time when linear, 256 when quadratic. A
      // pause of the machine (a collection, another process) is told apart by measuring again.
      // A floor of 150 ms: a base of a millisecond or two is mostly the machine's noise.
      const bound = small * 48 + 150;
      let large = time(shape(800_000));
      for (let k = 0; k < 2 && large > bound; k++) large = Math.min(large, time(shape(800_000)));
      if (large > bound) slow.push(`${name}: 50 KB ${small.toFixed(1)} ms, 800 KB ${large.toFixed(0)} ms`);
    }
    expect(slow).toEqual([]);
  });
});

describe("URL masking on generated URLs", () => {
  const TOKEN = "Zq8Lw3Vn5Rt2Yp7Kd4Hs";
  /** What a path can hold: any character but a space, a quote, a bracket, a backslash, `?` and `#`. */
  const PATH = PUNCT.filter((c) => !"\"'`<>\\?#".includes(c));
  /** What can come right before a URL in a text: anything but a word's character, `/`, `:`, `.` and `-`. */
  const BEFORE = [...PUNCT.filter((c) => !"/:.-_".includes(c)), " ", "\n", ...UNICODE];
  const SCHEMES = ["https", "a", "ab+c.d-e", "x".repeat(31), "x".repeat(32), "x".repeat(33), "x".repeat(80)];

  function urls(): string[] {
    const out: string[] = [];
    for (const c of PATH)
      for (const query of [`?token=${TOKEN}`, `?a=1&sig=${TOKEN}`, `#access_token=${TOKEN}`]) {
        const path = `/a${c}b/c${c}${query}`;
        for (const scheme of SCHEMES) out.push(`${scheme}://example.com${path}`);
        for (const b of BEFORE) {
          out.push(`${b}${path}`, `x/y${b}${path}`, `a/b${b}c/d${b}${path}`, `${b}https://example.com${path}`);
          out.push(`${b}${"x".repeat(40)}://example.com${path}`, `_${b}https://example.com${path}`);
        }
        for (const q of ['"', "'", "`", '\\"']) out.push(`${q}${path}${q}`, `${q}x/y,${path}${q}`);
        out.push(`[link](${path})`, `a,b,${path},c`, `| x/y | ${path} |`, `href=${path}`, `url(${path})`);
        // Escaped in a JSON or script string, once or quoted again (JSON.stringify doubles the
        // backslashes: 2, 4; an encoder that escapes `/` too: 3, 7, 15):
        // a path after `\n`, slashes as `\/`, `&` as `\u0026`.
        for (const level of [1, 2, 3, 4, 7, 15]) {
          const b = "\\".repeat(level);
          const json = (u: string) => u.replaceAll("/", `${b}/`).replaceAll("&", `${b}u0026`);
          out.push(
            `"/a?x=1${b}n${path}"`,
            `"x${b}t${path}"`,
            `"${json(path)}"`,
            `"https:${json(`//example.com${path}`)}"`,
          );
          out.push(`"https:${json(`//user:${TOKEN}@example.com/p`)}"`);
        }
      }
    return out;
  }

  it("masks a credential in a URL whatever comes before it and whatever its path holds", () => {
    // What can end the piece right after the URL too: a question, an empty fragment.
    const leaks = urls()
      .flatMap((url) => ["", "?", "#", "?#", "#?"].map((end) => `${url}${end}`))
      .filter((url) => new UrlMask().text(`see ${url} here`).includes(TOKEN));
    expect(leaks).toEqual([]);
  });
});
