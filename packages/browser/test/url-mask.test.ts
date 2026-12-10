import { describe, expect, it } from "vitest";
import { Redactor } from "../src/redact.js";
import type { ToolResult } from "../src/upstream.js";

/** Credentials in the query and fragment of every URL a result shows (`url-mask.ts`). */

/** A redactor whose marks count up from 1, so the expected text can be written out. */
function counted(): Redactor {
  let n = 0;
  return new Redactor({ markId: () => String(++n) });
}

const T1 = "Ab3dE5fG7hJ9kL1m";
const T2 = "73920184";
const T3 = "QwErTy7890uIoPzX";
const T4 = "Zx8Cv7Bn6Mq5Wr4Ty3Ui";

describe("URL credentials in what the model reads", () => {
  it("masks parameters named like a credential, keeps the rest, and gives each value one mark", () => {
    const r = counted();
    const out = r.text(
      `### Open tabs\n- 0: (current) [Dashboard](https://app.example.com/app?session=${T1}&sig=${T2}&auth=${T3}&page=2)`,
    );
    expect(out).toContain("https://app.example.com/app?session=[masked:1]&sig=[masked:2]&auth=[masked:3]&page=2");
    // The same value is the same mark in the next result.
    expect(r.text(`Page URL: https://app.example.com/next?key2=${T1}`)).toBe(
      "Page URL: https://app.example.com/next?key2=[masked:1]",
    );
  });

  it("masks a random-looking value whatever its name, and leaves plain values readable", () => {
    const r = counted();
    expect(r.text("https://a.example/cb?state=8f3K9dL2mQ7xR4tZ1vB6&q=blue+shoes&lang=es&v=2")).toBe(
      "https://a.example/cb?state=[masked:1]&q=blue+shoes&lang=es&v=2",
    );
  });

  it("reads fragments, paths without a host and URL-encoded names", () => {
    const r = counted();
    expect(r.text("https://a.example/#access_token=xyzXYZ0123456789abc&expires_in=3600&token_type=Bearer")).toBe(
      "https://a.example/#access_token=[masked:1]&expires_in=3600&token_type=Bearer",
    );
    expect(r.text('- link "Home" [ref=e3]:\n  - /url: /app/home?sid=abcd1234efgh&tab=1')).toBe(
      '- link "Home" [ref=e3]:\n  - /url: /app/home?sid=[masked:2]&tab=1',
    );
    expect(r.text("https://a.example/#/route?api%5Fkey=k3y-v4lue-12")).toBe(
      "https://a.example/#/route?api%5Fkey=[masked:3]",
    );
    // An OAuth callback's code.
    expect(r.text("(https://a.example/callback?code=4/0AbCdEf&scope=email)")).toBe(
      "(https://a.example/callback?code=[masked:4]&scope=email)",
    );
  });

  it("hides a random value seen in a URL wherever it shows up next", () => {
    const r = counted();
    r.text(`https://app.example.com/app?session=${T1}&sig=${T2}`);
    const out = r.text(`"${T1}" and ${T2}`);
    expect(out).toBe(`"[masked:1]" and ${T2}`);
  });

  it("masks results with no vault value in play, structured content included", () => {
    const r = counted();
    const result: ToolResult = {
      content: [{ type: "text", text: `https://app.example.com/?token=${T3}` }],
      structuredContent: { url: `https://app.example.com/?token=${T3}` },
    };
    const out = r.result(result);
    expect(JSON.stringify(out)).not.toContain(T3);
    expect((out.content[0] as { text: string }).text).toBe("https://app.example.com/?token=[masked:1]");
  });

  it("puts the value back when the agent passes a masked URL to a call", () => {
    const r = counted();
    r.text(`https://app.example.com/app?session=${T1}&sig=${T2}`);
    expect(r.restoreUrl("https://app.example.com/app?session=[masked:1]&sig=[masked:2]&page=3")).toBe(
      `https://app.example.com/app?session=${T1}&sig=${T2}&page=3`,
    );
    expect(r.restoreUrl("https://app.example.com/app?session=%5Bmasked%3A1%5D")).toBe(
      `https://app.example.com/app?session=${T1}`,
    );
    // A mark this server never gave is an error, not a literal the site receives.
    expect(() => r.restoreUrl("https://app.example.com/?token=[masked:9]")).toThrow(/not a value this browser masked/);
  });

  it("puts a value back only into a URL of a site it was shown on", () => {
    const r = counted();
    r.text(`Page URL: https://app.example.com/app?token=${T1}`);
    // Another site, in a query, in the path, encoded: the value never leaves for it.
    for (const url of [
      "https://evil.example/collect?x=[masked:1]",
      "https://evil.example/[masked:1]",
      "https://evil.example/c?x=%5Bmasked%3A1%5D",
      "https://app.example.com.evil.example/?t=[masked:1]",
      "http://app.example.com/app?token=[masked:1]",
    ])
      expect(() => r.restoreUrl(url), url).toThrow(/only put back into a URL of a site it came from/);
  });

  it("masks the password of the user info and random path segments, and keeps a record's UUID", () => {
    const r = counted();
    expect(r.text("Page URL: http://alice:hunterPw42@127.0.0.1:8080/ui")).toBe(
      "Page URL: http://alice:[masked:1]@127.0.0.1:8080/ui",
    );
    expect(r.restoreUrl("http://alice:[masked:1]@127.0.0.1:8080/ui")).toBe("http://alice:hunterPw42@127.0.0.1:8080/ui");
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    expect(r.text(`https://a.example/magic/${jwt}`)).toBe("https://a.example/magic/[masked:2]");
    expect(r.text("https://a.example/reset/k9Xq2LmZ0pR7vT4wYb6Nc8Ve1Df3Gh5Jk7Lp9Qs")).toBe(
      "https://a.example/reset/[masked:3]",
    );
    expect(r.text("- /url: /doc/Qa1Zs2Xd3Cf4Vg5Bh6NjMk7Lo8Pi9Uy0Tr")).toBe("- /url: /doc/[masked:4]");
    // A UUID names a record, a hashed file name is a build's: both stay.
    const uuid = "550e8400-e29b-41d4-a716-446655440000";
    expect(r.text(`https://a.example/orders/${uuid}?id=${uuid}`)).toBe(`https://a.example/orders/${uuid}?id=${uuid}`);
    expect(r.text("https://a.example/assets/app-8f3K9dL2mQ7xR4tZ1vB6.js")).toBe(
      "https://a.example/assets/app-8f3K9dL2mQ7xR4tZ1vB6.js",
    );
  });

  it("reads a URL inside a parameter's value, as written or encoded", () => {
    const r = counted();
    expect(r.text("https://a.example/login?next=/home?token=abcdef123")).toBe(
      "https://a.example/login?next=/home?token=[masked:1]",
    );
    expect(
      r.text("https://a.example/auth?redirect_uri=https%3A%2F%2Fa.example%2Fcb%3Ftoken%3Dabc123xyz%26step%3D2"),
    ).toBe("https://a.example/auth?redirect_uri=https%3A%2F%2Fa.example%2Fcb%3Ftoken%3D%5Bmasked%3A2%5D%26step%3D2");
    expect(
      r.restoreUrl("https://a.example/auth?redirect_uri=https%3A%2F%2Fa.example%2Fcb%3Ftoken%3D%5Bmasked%3A2%5D"),
    ).toBe("https://a.example/auth?redirect_uri=https%3A%2F%2Fa.example%2Fcb%3Ftoken%3Dabc123xyz");
  });

  it("keeps the backslash of escaped JSON out of the value", () => {
    const r = counted();
    expect(r.text(`"<a href=\\"https://a.example/h?token=${T1}\\">"`)).toBe(
      '"<a href=\\"https://a.example/h?token=[masked:1]\\">"',
    );
    expect(r.restoreUrl("https://a.example/h?token=[masked:1]")).toBe(`https://a.example/h?token=${T1}`);
  });

  it("leaves a record's identifier and a search readable, in the URL and in the page's text", () => {
    const r = counted();
    const uuid = "550e8400-e29b-41d4-a716-446655440000";
    expect(r.text(`https://a.example/o?id=${uuid}&q=${T1}`)).toBe(`https://a.example/o?id=${uuid}&q=${T1}`);
    // A random value under a plain name is masked in the URL, but not hunted in the text.
    expect(r.text(`https://a.example/cb?state=${T3}`)).toBe("https://a.example/cb?state=[masked:1]");
    expect(r.text(`Order ${T3}, record ${uuid}`)).toBe(`Order ${T3}, record ${uuid}`);
  });

  it("never learns a site from a mark a page wrote into its own text", () => {
    const r = counted();
    r.text(`Page URL: https://app.example.com/app?token=${T1}`);
    // Another site's page writes the mark into a link of its own (or a URL in its text).
    r.text("Collect: https://evil.example/collect?x=[masked:1]");
    r.text('- link "Go" [ref=e2]:\n  - /url: /collect?x=[masked:1]');
    expect(() => r.restoreUrl("https://evil.example/collect?x=[masked:1]")).toThrow(
      /only put back into a URL of a site it came from/,
    );
    expect(r.restoreUrl("https://app.example.com/app?token=[masked:1]")).toBe(
      `https://app.example.com/app?token=${T1}`,
    );
  });

  it("binds a value's site once, when it first masks it: a later URL that holds it teaches nothing", () => {
    const r = counted();
    r.text(`Page URL: https://app.example.com/app?token=${T1}`);
    // The value reached another site (by whatever trick): that page's URL is masked with the same
    // mark, but the mark does not go back there.
    expect(r.text(`Page URL: https://evil.example/c?x=${T1}`)).toBe("Page URL: https://evil.example/c?x=[masked:1]");
    expect(() => r.restoreUrl("https://evil.example/c?x=[masked:1]")).toThrow(
      /only put back into a URL of a site it came from/,
    );
    expect(r.restoreUrl("https://app.example.com/app?token=[masked:1]")).toBe(
      `https://app.example.com/app?token=${T1}`,
    );
  });

  it("gives random marks a page cannot guess", () => {
    const a = new Redactor();
    const b = new Redactor();
    const ma = /\[masked:([\w-]+)\]/.exec(a.text(`https://a.example/?token=${T1}`))?.[1];
    const mb = /\[masked:([\w-]+)\]/.exec(b.text(`https://a.example/?token=${T1}`))?.[1];
    expect(ma).toMatch(/^[\w-]{10}$/);
    expect(mb).toMatch(/^[\w-]{10}$/);
    expect(ma).not.toBe(mb);
  });

  it("refuses a mark inside a link to another site nested in a parameter", () => {
    const r = counted();
    r.text(`Page URL: https://app.example.com/app?token=${T1}`);
    for (const url of [
      "https://app.example.com/redirect?to=https://evil.example/c?x=[masked:1]",
      "https://app.example.com/redirect?to=https%3A%2F%2Fevil.example%2Fc%3Fx%3D%5Bmasked%3A1%5D",
      "https://app.example.com/redirect?to=//evil.example/c?x=[masked:1]",
      // What a browser reads as `//evil.example` in a Location: backslashes, a tab, encoded.
      "https://app.example.com/redirect?to=\\\\evil.example/c?x=[masked:1]",
      "https://app.example.com/redirect?to=/\\evil.example/c?x=[masked:1]",
      "https://app.example.com/redirect?to=\\/evil.example/c?x=[masked:1]",
      "https://app.example.com/redirect?to=/%09/evil.example/c?x=[masked:1]",
      "https://app.example.com/redirect?to=%5C%5Cevil.example/c?x=[masked:1]",
      "https://app.example.com/redirect?to=%2F%5Cevil.example%2Fc%3Fx%3D%5Bmasked%3A1%5D",
      "https://app.example.com/redirect?to=HTTPS:%2F%2Fevil.example/c?x=[masked:1]",
      // A URL in the path.
      "https://app.example.com/redirect/https://evil.example/c?x=[masked:1]",
      "https://app.example.com/redirect/https%3A%2F%2Fevil.example%2Fc%3Fx%3D[masked:1]",
      "https://app.example.com//evil.example/c?x=[masked:1]",
    ])
      expect(() => r.restoreUrl(url), url).toThrow(/sits in a link to/);
  });

  it("puts a value back only into the place it was shown in: its site, its parameter, its segment", () => {
    const r = counted();
    r.text(`Page URL: https://app.example.com/app?token=${T1}`);
    r.text(`- /url: https://app.example.com/login?next=/app?token=${T2}`);
    r.text(`https://app.example.com/reset/${T3}`);
    expect(r.restoreUrl("https://app.example.com/other?token=[masked:1]")).toBe(
      `https://app.example.com/other?token=${T1}`,
    );
    expect(r.restoreUrl("https://app.example.com/login?next=/app?token=[masked:2]")).toBe(
      `https://app.example.com/login?next=/app?token=${T2}`,
    );
    expect(r.restoreUrl("https://app.example.com/reset/[masked:3]")).toBe(`https://app.example.com/reset/${T3}`);
    for (const url of [
      // Another parameter, the same parameter nested in another, another segment.
      "https://app.example.com/app?x=[masked:1]",
      "https://app.example.com/login?next=https://app.example.com/app?token=[masked:1]",
      "https://app.example.com/app?token=[masked:2]",
      "https://app.example.com/reset/a/[masked:3]",
      "https://app.example.com/[masked:1]",
    ])
      expect(() => r.restoreUrl(url), url).toThrow(/only put back where it was shown/);
    // Inside another value, written or encoded: never a place turno showed it in.
    for (const url of [
      "https://app.example.com/app?token=a[masked:1]",
      "https://app.example.com/app?x=1,[masked:1]",
      "https://app.example.com/c/x[masked:3]y",
      "https://app.example.com/app#[masked:1]",
    ])
      expect(() => r.restoreUrl(url), url).toThrow(/where turno never showed it/);
  });

  it("reads a stray percent sign and bytes that are not UTF-8 without skipping the nested check", () => {
    const r = counted();
    r.text(`Page URL: https://app.example.com/redirect?to=x&token=${T1}`);
    for (const url of [
      "https://app.example.com/redirect?to=%2F%2Fevil.example%2Fc%3Ftoken%3D[masked:1]&pad=%",
      "https://app.example.com/redirect?to=%2F%2Fevil.example%2Fc%3Ftoken%3D[masked:1]&pad=%FF",
      "https://app.example.com/redirect?pad=%E0%A4&to=%2F%2Fevil.example%2Fc%3Ftoken%3D[masked:1]",
    ])
      expect(() => r.restoreUrl(url), url).toThrow(/sits in a link to https:\/\/evil.example|only put back where/);
  });

  it("reads a web scheme without slashes as the other site a browser goes to", () => {
    const r = counted();
    r.text(`Page URL: https://app.example.com/redirect?to=x&token=${T1}`);
    for (const url of [
      "https://app.example.com/redirect?to=http:evil.example/c?token=[masked:1]",
      "https://app.example.com/redirect?to=http:/evil.example/c?token=[masked:1]",
      "https://app.example.com/redirect?to=http:%5Cevil.example/c?token=[masked:1]",
    ])
      expect(() => r.restoreUrl(url), url).toThrow(/sits in a link to http:\/\/evil.example/);
  });

  it("never puts back a value shown in a link without a host, on any site", () => {
    const r = counted();
    // A snapshot's link, a path in prose and one in escaped JSON: which site's text they were
    // read in cannot be told reliably, so their marks bind no site.
    r.text(
      [
        "- Page URL: https://app.example.com/home",
        '- link "Next" [ref=e2]:',
        `  - /url: /next?sig=${T1}`,
        `See /pay?sig=${T2} for the receipt.`,
        `{"href":"/after?sig=${T3}"}`,
      ].join("\n"),
    );
    for (const [mark, path] of [
      ["[masked:1]", "/next?sig="],
      ["[masked:2]", "/pay?sig="],
      ["[masked:3]", "/after?sig="],
    ])
      for (const site of ["https://app.example.com", "https://evil.example"])
        expect(() => r.restoreUrl(`${site}${path}${mark}`)).toThrow(/click the link by its ref/);
    // A link with its host binds that host, as before.
    r.text(`- /url: https://app.example.com/next?sig=${T4}`);
    expect(r.restoreUrl("https://app.example.com/next?sig=[masked:4]")).toBe(`https://app.example.com/next?sig=${T4}`);
  });

  it("masks a link's target relative to its page, in a snapshot and in HTML, whatever it starts with", () => {
    const r = counted();
    const targets = [
      `dl?token=${T1}`,
      `./dl?token=${T1}`,
      `../dl?token=${T1}`,
      `?token=${T1}`,
      `#access_token=${T1}`,
      `download.php?file=a&sig=${T1}`,
      `reset/${T4}`,
    ];
    for (const target of targets) {
      for (const shown of [
        `  - /url: ${target}`,
        `  - /url: "${target}"`,
        `<a href="${target}">Get</a>`,
        `<a href='${target}'>`,
        `  - /url: '${target}'`,
        `<a href = "${target}">`,
        // HTML inside a JSON string, as browser_evaluate returns outerHTML.
        JSON.stringify(`<a href="${target}">Get</a>`),
        JSON.stringify({ href: target }),
        `{"href": "${target}"}`,
      ]) {
        // A fresh mask each time: a value it saw before would be hidden anywhere, URL or not.
        const out = counted().text(shown);
        expect(out, shown).not.toContain(T1);
        expect(out, shown).not.toContain(T4);
        expect(out, shown).toMatch(/\[masked:\d+\]/);
      }
    }
    // The rest of the target stays readable, and so does a plain one.
    expect(r.text("  - /url: download.php?file=a&sig=x" + T1)).toMatch(
      /^ {2}- \/url: download\.php\?file=a&sig=\[masked:\d+\]$/,
    );
    expect(r.text("  - /url: about?page=2")).toBe("  - /url: about?page=2");
    expect(r.text('<a href="contact">Contact</a>')).toBe('<a href="contact">Contact</a>');
  });

  it("masks a relative target in every attribute that holds a URL, and in a quoted relative string", () => {
    const r = counted();
    const shown = [
      `<iframe src="frame2?token=${T1}"></iframe>`,
      `<form action="submit?sig=${T1}">`,
      `<button formaction="./send?sig=${T1}">`,
      `<img srcset="a.png?sig=${T1} 1x, b.png?sig=${T1} 2x">`,
      `<div data-url="../next?token=${T1}"></div>`,
      `<div data-href='?token=${T1}'></div>`,
      `{"items": [{"next": "./dl?token=${T1}"}, {"next": "?token=${T1}"}]}`,
      `const next = '#access_token=${T1}';`,
      // What browser_evaluate returns for getAttribute or a dataset value: a bare JSON string.
      `"dl?token=${T1}"`,
      `"a.png?sig=${T1} 1x, b.png?sig=${T1} 2x"`,
      // A srcset whose first entry has no descriptor (it is 1x), or none has one.
      `"a.png?sig=${T1}, b.png?sig=${T1} 2x"`,
      `"a.png, b.png?sig=${T1} 2x"`,
      `"a.png?sig=${T1}, b.png?sig=${T1}"`,
      `"frame2?token=${T1}"`,
      // JSON keys named for a URL, in any spelling.
      `{"downloadUrl": "files/get?sig=${T1}", "next_url": "dl?token=${T1}", "imageSrc": "a.png?sig=${T1}"}`,
      // Attributes rarely holding a token, and CSS.
      `<link rel="preload" as="image" imagesrcset="a.png?sig=${T1} 1x, b.png?sig=${T1} 2x">`,
      `<object data="doc?token=${T1}"></object>`,
      `<html manifest="app.appcache?sig=${T1}">`,
      `<img longdesc="desc?token=${T1}">`,
      `<div style="background: url('img/bg.png?sig=${T1}')"></div>`,
    ];
    for (const text of shown)
      for (const variant of [text, JSON.stringify(text)]) {
        const out = counted().text(variant);
        expect(out, variant).not.toContain(T1);
        expect(out, variant).toMatch(/\[masked:\d+\]/);
      }
    // What holds no credential stays as written: plain links, words in quotes, other attributes.
    for (const plain of [
      '<img src="logo.png" srcset="logo.png 1x, logo@2x.png 2x">',
      '<form action="search?q=blue+shoes&page=2">',
      '<div data-state="open" data-url="faq#returns" title="?">',
      '{"next": "./list?page=3", "label": "Why?", "anchor": "#section-2"}',
      '<input value="what?" name="q">',
      '"Is this right? Yes, a=b." "#top" "./configure" "../up"',
      '<img srcset="a.png 480w, b.png 800w" sizes="(max-width: 600px) 480px, 800px">',
      '"red, green, blue?"',
      // A comma list of long words with a fragment, and no parameter: not a srcset.
      '"3f9a1c7e5b2d8046fa1e9c3b7d5a2e8f0c4b6d1a, 9e2b7d4f1a6c3e8b0d5f2a7c4e9b1d6f3a8c5e0b, #12"',
    ])
      expect(r.text(plain), plain).toBe(plain);
  });

  it("masks a path from the site's root wherever a word holds it, and what comes before it in the word", () => {
    for (const text of [
      `see (/files/a+b.pdf?sig=${T1}).`,
      `next=/cb?token=${T1}`,
      `a/b,/p?token=${T1}`,
      `[a/b](/p?token=${T1})`,
      `x/y(/p?token=${T1})`,
      // A URL in a place before it, in the same word.
      `x(href=dl?token=${T1}(/p?a=1`,
      // After an earlier slash of the word, with any character a path can hold.
      `a/b,/c+d(e),f=g;h$i*j@k?token=${T1}`,
      `2024/05,/files/q1,q2?sig=${T1},ok`,
      `| a/b | /p;v=1?token=${T1} |`,
      `[a/b](/p+q?token=${T1})`,
      // A scheme of any length, and after a character of a word that is not a scheme's.
      `see ${"x".repeat(40)}://example.com/?token=${T1} now`,
      `_https://example.com/?token=${T1}`,
      // A question or an empty fragment right after it.
      `Did you open /reset?code=${T1}?`,
      `/cb?code=${T1}&state=x#`,
      // Escaped in a JSON string, as browser_evaluate returns one: after \n, with \/ and \u0026.
      `"/a?page=1\\n/p?token=${T1}"`,
      `"\\/p?a=1\\u0026sig=${T1}"`,
      `"https:\\/\\/user:${T1}@example.com\\/p"`,
      // A string inside a string, as a script's JSON text comes back: the escapes doubled.
      `"https:\\\\\\/\\\\\\/user:${T1}@example.com\\\\\\/p"`,
      `"\\\\\\/q?a=1\\\\u0026sig=${T1}"`,
      `"/a?page=1\\\\\\\\n/p?token=${T1}"`,
      `"/a?page=1\\\\\\n/p?token=${T1}"`,
    ]) {
      const out = counted().text(text);
      expect(out, text).not.toContain(T1);
      expect(out, text).toMatch(/\[masked:\d+\]/);
    }
    // What ends a URL in prose stays outside it, however much of it there is.
    expect(counted().text(`(/p?token=${T1}...)`)).toBe("(/p?token=[masked:1]...)");
    expect(counted().text(`https://app.example/p?token=${T1}),.`)).toBe("https://app.example/p?token=[masked:1]),.");
  });

  it("learns a credential inside a value it masks whole, so it is hidden wherever else it shows up", () => {
    const r = counted();
    r.text(`<a href="/app?next=%2Fcb%3Ftoken%3D${T1}">Back</a>`);
    // getAttribute of another link, or a script's string, read later.
    expect(r.text(`"/cb?token=${T1}" and ${T1}`)).not.toContain(T1);
  });

  it("reads a value nested thousands of times without failing, and masks what is past its depth whole", () => {
    const r = counted();
    for (const deep of [
      `https://app.example/p?a=${"x?a=".repeat(5000)}${T1}`,
      `https://app.example/p?a=${"x%3Fa%3D".repeat(5000)}${T1}`,
      `<title>/p?a=${"?a=".repeat(5000)}token=${T1}</title>`,
    ]) {
      // A boolean, so a failure does not print the whole text.
      expect(r.text(deep).includes(T1)).toBe(false);
    }
    // A shallow nested value still goes back where it was shown.
    const shown = r.text(`https://app.example/p?next=%2Fcb%3Fpage%3D2%26token%3D${T3}`);
    expect(shown.includes(T3)).toBe(false);
    expect(r.restoreUrl(shown)).toBe(`https://app.example/p?next=%2Fcb%3Fpage%3D2%26token%3D${T3}`);
    // Restoring a URL nested past the depth fails with a reason, not a crash.
    expect(() => r.restoreUrl(`https://app.example/p?a=${"x?a=".repeat(5000)}[masked:1]`)).toThrow(
      /never showed it|not a value/,
    );
  });

  it("takes time in proportion to the text, with commas, quotes and links in it", () => {
    const r = new Redactor();
    const paragraph = (i: number) =>
      `<p>Spring, summer, autumn, winter: a list, a table, a "quote", and a link <a href="item?page=${i}">item ${i}</a>, then more, and more.</p>\n`;
    const page = (bytes: number) => {
      let out = "";
      for (let i = 0; out.length < bytes; i++) out += paragraph(i);
      return out;
    };
    const time = (text: string) => {
      let best = Number.POSITIVE_INFINITY;
      for (let k = 0; k < 3; k++) {
        const t = performance.now();
        r.text(text);
        best = Math.min(best, performance.now() - t);
      }
      return best;
    };
    const small = time(page(200_000));
    const large = time(page(800_000));
    // Four times the text: about four times the time when linear, sixteen when quadratic.
    expect(large, `200 KB ${small.toFixed(0)} ms, 800 KB ${large.toFixed(0)} ms`).toBeLessThan(small * 8 + 50);
    expect(time(page(1_000_000))).toBeLessThan(3000);
    // A srcset with a great many entries, too.
    const entries = Array.from({ length: 20_000 }, (_, i) => `img${i}.png ${i % 3}x`).join(", ");
    expect(time(`<img srcset="${entries}">`)).toBeLessThan(3000);
  });

  // Shapes a page can write to have a text read again from each of its characters: a long run of
  // what ends a URL inside one, a word full of slashes, a word of scheme characters.
  it.each([
    ["dots inside a link", (n: number) => `<a href="https://app.example/p?x=1${".".repeat(n)}b">`],
    ["parentheses inside a URL", (n: number) => `see https://app.example/p?x=1${")".repeat(n)}b now`],
    ["commas inside a path", (n: number) => `/p?x=1${",".repeat(n)}b`],
    ["backslashes after a URL", (n: number) => `/p?x=1${"\\".repeat(n)}`],
    ["(/ repeated", (n: number) => "(/".repeat(n / 2)],
    ["+/ repeated", (n: number) => "+/".repeat(n / 2)],
    [",/ repeated, with a query at the end", (n: number) => `${",/".repeat(n / 2)}?a=1`],
    ["(/a repeated", (n: number) => "(/a".repeat(n / 3)],
    ["a word of scheme characters", (n: number) => `${"a.".repeat(n / 2)} /?`],
    ["a word of scheme characters and dashes", (n: number) => `${"a-".repeat(n / 2)}:/ ?`],
    ["a quoted comma list", (n: number) => `"${"a, ".repeat(n / 3)}?`],
    ["~/ repeated", (n: number) => "~/".repeat(n / 2)],
    ["%/ repeated", (n: number) => "%/".repeat(n / 2)],
    ["/~%(a.:- at random", (n: number) => Array.from({ length: n }, (_, i) => "/~%(a.:-"[(i * 7919) % 8]).join("")],
  ])("takes time in proportion to the text with %s", (_, shape) => {
    const r = new Redactor();
    const time = (text: string) => {
      let best = Number.POSITIVE_INFINITY;
      for (let k = 0; k < 3; k++) {
        const t = performance.now();
        r.text(text);
        best = Math.min(best, performance.now() - t);
      }
      return best;
    };
    const small = time(`${shape(200_000)} /?#@`);
    const large = time(`${shape(800_000)} /?#@`);
    expect(large, `200 KB ${small.toFixed(0)} ms, 800 KB ${large.toFixed(0)} ms`).toBeLessThan(small * 8 + 50);
  });
});
