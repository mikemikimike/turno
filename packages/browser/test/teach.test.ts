import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import type { BrowserContext, Page } from "patchright-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Flow, type FlowStep, MAX_FLOW_STEPS, writeFlow } from "../src/flows.js";
import { addIdentity } from "../src/identities.js";
import type { ElementInfo } from "../src/recorder.js";
import { LOGIN_SELECTORS } from "../src/login-tool.js";
import { Redactor } from "../src/redact.js";
import { replayTool } from "../src/replay.js";
import { SENSITIVE_MARK } from "../src/sensitive.js";
import { writeIdentitySettings } from "../src/settings.js";
import { TeachSession } from "../src/teach.js";
import type { PasskeyReport } from "../src/passkey.js";
import { vaultAdd, vaultAddPasskey, vaultSetSubmit } from "../src/vault.js";
import { memorySecretStore } from "./helpers/memory-secret-store.js";
import { type Sandbox, sandbox } from "./helpers/sandbox.js";

/**
 * How teach mode turns the person's input into flow steps, without a browser: the reports the
 * page's script sends are handed to the session as they would arrive over the protocol.
 */

const LOGIN = "https://shop.example/login";
const USERNAME = "ada@example.com";
const PASSWORD = "Vault-pass-1";
const TOTP = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";

/** What the page script reports `browser_login` would fill as an input is typed, by CSS path. */
type Fills = Partial<Record<"username" | "password" | "code", string>>;
/** The stand-in page's: its fields named `user` and `pw`. */
const PAGE_FILLS: Fills = { username: 'input[name="user"]', password: 'input[name="pw"]' };

let sb: Sandbox;
beforeEach(() => {
  sb = sandbox();
  addIdentity("teach", sb.env);
});
afterEach(() => sb.cleanup());

interface Field {
  name?: string;
  id?: string;
  type?: string;
  autocomplete?: string;
  tag?: string;
  role?: string;
  label?: string;
}

function seen(f: Field, form: string) {
  const info: ElementInfo = {
    tag: f.tag ?? "input",
    // A button without a type attribute reads `submit`, as the page reports it.
    type: f.type ?? (f.tag === "button" ? "submit" : "text"),
    autocomplete: f.autocomplete ?? "",
    name: f.name ?? "",
    id: f.id ?? "",
    text: "",
    css: f.id ? `#${f.id}` : `input[name="${f.name}"]`,
  };
  return { seen: { role: f.role ?? "textbox", name: f.label ?? f.name ?? "", label: "", landmark: "" }, info, form };
}

/** A teach session on a stand-in tab, and what the person does in it. */
async function teach(url = LOGIN, store = memorySecretStore(), changed = () => {}) {
  let at = url;
  let fills = PAGE_FILLS;
  const page = {
    url: () => at,
    isClosed: () => false,
    bringToFront: async () => {},
    opener: async () => null,
  } as unknown as Page;
  const context = {
    pages: () => [page],
    on: () => {},
    off: () => {},
    newCDPSession: async () => {
      throw new Error("no protocol here");
    },
  } as unknown as BrowserContext;
  const session = new TeachSession(context, { id: "teach", env: sb.env }, new Redactor(), "taught", changed, store);
  await session.start(undefined, page);
  const inner = session as unknown as { report(p: Page, r: unknown): void; newDocument(p: Page): void };
  const report = (r: Record<string, unknown>) => inner.report(page, { url: at, at: Date.now(), ...r });
  return {
    session,
    type: (f: Field, value: string, form = "#login", sensitive = false) =>
      report({
        kind: "type",
        el: seen(f, form),
        chars: value.length,
        ...(sensitive ? { sensitive: true } : { value }),
        ...((f.tag ?? "input") === "input" ? { fills } : {}),
      }),
    /** The fields browser_login would fill on the page from now on (the page changed). */
    page: (next: Fills) => {
      fills = next;
    },
    click: (f: Field, form = "#login") => report({ kind: "click", el: seen(f, form) }),
    check: (f: Field, form = "#login") => report({ kind: "check", el: seen(f, form), checked: true }),
    /** A key on an element of `form`, or on the page itself with `on` null. */
    key: (key: string, form = "#login", on: Field | null = { name: "x" }) =>
      report({ kind: "key", key, ...(on ? { el: seen(on, form) } : {}) }),
    /** The tab moves to another document at `next`. */
    go: (next: string) => {
      at = next;
      inner.newDocument(page);
    },
    save: (): { flow: Flow; text: string } => {
      const { flow, file } = session.save([]);
      return { flow, text: readFileSync(file, "utf8") };
    },
  };
}

async function withVault(store = memorySecretStore(), totp?: string) {
  await vaultAdd(
    "teach",
    "shop",
    { urls: [LOGIN], username: USERNAME, password: PASSWORD, ...(totp ? { totp } : {}) },
    { env: sb.env, store },
  );
  return store;
}

/** The steps of a saved flow, each by its element's name or its tool, a submit a replay may skip marked. */
function stepsOf(flow: Flow): string[] {
  return flow.steps.map((s) => `${s.targets?.target?.description ?? s.tool}${s.signInSubmit ? " (submit)" : ""}`);
}

const SUBMIT: Field = { tag: "button", type: "submit", role: "button", label: "Sign in", id: "go" };

describe("what a taught flow keeps of a value", () => {
  it("keeps no value for a card number field known only by its name", async () => {
    const t = await teach("https://shop.example/pay");
    t.type({ name: "cardnumber" }, "4242424242424242", "#pay");
    t.type({ name: "card_holder" }, "Ada Lovelace", "#pay");
    const { flow, text } = t.save();
    expect(flow.params.map((p) => [p.sensitive, p.default])).toEqual([
      [true, undefined],
      [false, "Ada Lovelace"],
    ]);
    expect(text).not.toContain("4242");
  });

  it("keeps no value for a password field or a vault value, before any browser_login", async () => {
    const store = await withVault();
    // Not on the vault site's origin: the values stay steps, with no value kept.
    const t = await teach("https://other.example/form", store);
    t.type({ name: "pw", type: "password" }, "", "#f", true);
    t.type({ name: "note" }, PASSWORD, "#f");
    t.type({ name: "who" }, USERNAME, "#f");
    t.type({ name: "city" }, "Lima", "#f");
    const { flow, text } = t.save();
    expect(flow.params.map((p) => [p.sensitive, p.default])).toEqual([
      [true, undefined],
      [true, undefined],
      [true, undefined],
      [false, "Lima"],
    ]);
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(USERNAME);
  });

  it("treats a field named only `code` in a sign-in form as a one-time code, and not elsewhere", async () => {
    const t = await teach("https://shop.example/account");
    t.type({ name: "code" }, "123456", "form#login-form");
    t.type({ name: "code" }, "SPRING", "form#coupon");
    t.type({ name: "promo_code" }, "SUMMER", "form#login-form");
    const { flow } = t.save();
    expect(flow.params.map((p) => [p.sensitive, p.default])).toEqual([
      [true, undefined],
      [false, "SPRING"],
      [false, "SUMMER"],
    ]);
  });

  it("keeps no locator or name that holds what the page replaced by the mark (a typed secret shown again)", async () => {
    const t = await teach("https://shop.example/pay");
    t.type({ name: "cardnumber" }, "", "#pay", true);
    // The page script replaced the card number the page now shows on a button by the mark.
    t.click(
      { tag: "button", role: "button", label: `Pay with ${SENSITIVE_MARK}`, name: `pay-${SENSITIVE_MARK}` },
      "#pay",
    );
    const target = t.save().flow.steps[1]!.targets!.target!;
    expect(target.locators.filter((l) => l.selector.includes(SENSITIVE_MARK))).toEqual([]);
    expect(target.description).toBe(`Pay with ${SENSITIVE_MARK}`);
  });

  it("says once when the flow is full, and writes nothing more down", async () => {
    let changes = 0;
    const t = await teach("https://shop.example/list", memorySecretStore(), () => changes++);
    for (let i = 0; i < MAX_FLOW_STEPS; i++) t.key("Tab");
    expect(t.session.full).toBe(false);
    const before = changes;
    t.key("Tab");
    t.key("Escape");
    expect([t.session.count, t.session.full, changes - before]).toEqual([MAX_FLOW_STEPS, true, 1]);
  });
});

describe("a sign-in on a site of the vault", () => {
  it("starts only at a password or one-time code input, not at other values on the site", async () => {
    const t = await teach(`${LOGIN.replace("/login", "/checkout")}`, await withVault());
    // A checkout that asks for the account's email, a support text with the password in it.
    t.type({ name: "email", type: "email" }, ` ${USERNAME.toUpperCase()} `, "#checkout");
    t.type({ name: "address" }, "1 Main St", "#checkout");
    t.type({ name: "message", tag: "textarea" }, `my password is ${PASSWORD}`, "#support");
    t.type({ name: "note" }, `write to ${USERNAME}`, "#checkout");
    t.click({ tag: "button", type: "submit", role: "button", label: "Place order", id: "order" }, "#checkout");
    const { flow, text } = t.save();
    expect(flow.steps.map((s) => s.tool)).toEqual([
      "browser_type",
      "browser_type",
      "browser_type",
      "browser_type",
      "browser_click",
    ]);
    // The user name counts as the whole value only; the password also inside other text.
    expect(flow.params.map((p) => [p.sensitive, p.default])).toEqual([
      [true, undefined],
      [false, "1 Main St"],
      [true, undefined],
      [false, `write to ${USERNAME}`],
    ]);
    expect(text).not.toContain(PASSWORD);
  });

  it("keeps no vault value in what a step keeps of its element", async () => {
    const t = await teach("https://shop.example/home", await withVault());
    t.click({ tag: "a", role: "link", label: `Account ${USERNAME}`, name: USERNAME });
    // The page may show it in another case.
    t.click({ tag: "a", role: "link", label: `Account ${USERNAME.toUpperCase()}`, id: "acct" });
    const { flow, text } = t.save();
    expect(flow.steps.map((s) => s.tool)).toEqual(["browser_click", "browser_click"]);
    expect(text.toLowerCase()).not.toContain(USERNAME);
  });

  it("is one browser_login step, with the form's typing folded in across other steps", async () => {
    const t = await teach(LOGIN, await withVault());
    t.type({ name: "user" }, "ada");
    // A field browser_login does not fill stays a step of its own.
    t.type({ name: "company" }, "Acme");
    t.check({ name: "remember", type: "checkbox", role: "checkbox" });
    t.key("Tab");
    t.type({ name: "pw", type: "password" }, "", "#login", true);
    // The user name typed again after the password is part of the sign-in too.
    t.type({ name: "user" }, "ada2");
    t.click(SUBMIT);
    const { flow, text } = t.save();
    expect(stepsOf(flow)).toEqual(["company", "remember", "browser_press_key", "browser_login", "Sign in (submit)"]);
    expect(flow.steps[3]!.args).toEqual({ site: "shop", method: "password" });
    expect(flow.params.map((p) => p.default)).toEqual(["Acme"]);
    expect(text).not.toMatch(/"ada2?"/);
  });

  it("takes in only the user name field browser_login fills, not another one of the form (D)", async () => {
    const t = await teach(LOGIN, await withVault());
    // Two fields named like a user name: browser_login fills the first visible one only.
    t.type({ name: "user" }, "ada");
    t.type({ name: "login_hint" }, "work account");
    // A vault value typed into a field browser_login does not fill keeps no value, and stays.
    t.type({ name: "email_confirm" }, USERNAME);
    t.type({ name: "pw", type: "password" }, "", "#login", true);
    t.click(SUBMIT);
    const { flow, text } = t.save();
    expect(stepsOf(flow)).toEqual(["login_hint", "email_confirm", "browser_login", "Sign in (submit)"]);
    expect(flow.params.map((p) => [p.sensitive, p.default])).toEqual([
      [false, "work account"],
      [true, undefined],
    ]);
    expect(text).not.toContain(USERNAME);
  });

  it("keeps a user name typed before the page hid it (a sign-in that shows one field at a time)", async () => {
    const t = await teach(LOGIN, await withVault());
    t.type({ name: "user" }, "ada", "");
    t.click({ tag: "div", role: "button", label: "Next", id: "next" }, "");
    // The same document now shows the password field alone: browser_login would fill no user name.
    t.page({ password: 'input[name="pw"]' });
    t.type({ name: "pw", type: "password" }, "", "", true);
    t.key("Enter", "", { name: "pw", type: "password" });
    const { flow } = t.save();
    expect(stepsOf(flow)).toEqual(["user", "Next", "browser_login", "browser_press_key (submit)"]);
    expect(flow.params.map((p) => p.default)).toEqual(["ada"]);
  });

  it("starts no sign-in at a password field browser_login does not fill (a second one)", async () => {
    const t = await teach(LOGIN, await withVault());
    t.type({ name: "pw_confirm", type: "password" }, "", "#login", true);
    const { flow } = t.save();
    expect(stepsOf(flow)).toEqual(["pw_confirm"]);
    expect(flow.params.map((p) => [p.sensitive, p.default])).toEqual([[true, undefined]]);
  });

  it("folds the user name across a box checked or a button without a form too (E)", async () => {
    const t = await teach(LOGIN, await withVault());
    t.type({ name: "user" }, "ada", "");
    t.check({ name: "remember", type: "checkbox", role: "checkbox" }, "");
    t.click({ tag: "button", type: "button", role: "button", label: "Show password", id: "eye" }, "");
    t.type({ name: "pw", type: "password" }, "", "", true);
    t.key("Enter", "", { name: "pw", type: "password" });
    const { flow, text } = t.save();
    expect(stepsOf(flow)).toEqual(["remember", "Show password", "browser_login", "browser_press_key (submit)"]);
    expect(text).not.toContain('"ada"');
  });

  it("starts a sign-in at a one-time code only when the vault can fill it (I)", async () => {
    const codePage: Fills = { code: 'input[name="otp"]' };
    const otp: Field = { name: "otp", autocomplete: "one-time-code" };
    // No TOTP secret: a code sent by text message stays a step with no value, asked at each run.
    const sms = await teach(LOGIN, await withVault());
    sms.page(codePage);
    sms.type(otp, "123456", "#verify");
    sms.click({ ...SUBMIT, label: "Verify" }, "#verify");
    const { flow } = sms.save();
    expect(stepsOf(flow)).toEqual(["otp", "Verify"]);
    expect(flow.params.map((p) => [p.sensitive, p.default])).toEqual([[true, undefined]]);

    // A TOTP secret: browser_login fills the code.
    const totp = await teach(LOGIN, await withVault(memorySecretStore(), TOTP));
    totp.page(codePage);
    totp.type(otp, "123456", "#verify");
    totp.click({ ...SUBMIT, label: "Verify" }, "#verify");
    expect(stepsOf(totp.session.save([], { overwrite: true }).flow)).toEqual(["browser_login", "Verify (submit)"]);

    // The identity's policy turns TOTP off: browser_login would skip the code.
    writeIdentitySettings("teach", { policy: { disabled: ["totp"] } }, sb.env);
    const off = await teach(LOGIN, memorySecretStore());
    off.page(codePage);
    off.type(otp, "123456", "#verify");
    expect(stepsOf(off.session.save([], { overwrite: true }).flow)).toEqual(["otp"]);
  });

  it("takes in no typing before a submit on the same page (a sign-in that asks the user name first)", async () => {
    const t = await teach(LOGIN, await withVault());
    t.type({ name: "user" }, "ada");
    t.click({ tag: "button", role: "button", label: "Next", id: "next" });
    t.type({ name: "pw", type: "password" }, "", "#login", true);
    const { flow } = t.save();
    expect(flow.steps.map((s) => s.tool)).toEqual(["browser_type", "browser_click", "browser_login"]);
    expect(flow.params.map((p) => p.default)).toEqual(["ada"]);
  });

  it("goes on across a button that submits nothing (a show-password toggle), which is dropped", async () => {
    const t = await teach(LOGIN, await withVault());
    t.type({ name: "user" }, "ada");
    t.type({ name: "pw", type: "password" }, "", "#login", true);
    t.click({ tag: "button", type: "button", role: "button", label: "Show password", id: "eye" });
    t.click(SUBMIT);
    expect(stepsOf(t.save().flow)).toEqual(["browser_login", "Sign in (submit)"]);
  });

  it("keeps the click of a page that signs in from script, with a form or without one", async () => {
    for (const form of ["#login", ""]) {
      const t = await teach(LOGIN, await withVault());
      t.type({ name: "user" }, "ada", form);
      t.type({ name: "pw", type: "password" }, "", form, true);
      t.click({ tag: "button", type: "button", role: "button", label: "Log in", id: "js-login" }, form);
      t.go("https://shop.example/home");
      const { flow } = t.session.save([], { overwrite: true });
      expect(stepsOf(flow)).toEqual(["browser_login", "Log in"]);
    }
  });

  it("keeps a remember-me switch and a cookie banner's button before the sign-in, and the submit after it", async () => {
    const t = await teach(LOGIN, await withVault());
    t.type({ name: "user" }, "ada");
    t.type({ name: "pw", type: "password" }, "", "#login", true);
    t.click({ tag: "button", type: "button", role: "switch", label: "Remember me", id: "remember" });
    t.click({ tag: "button", type: "button", role: "button", label: "Accept all cookies", id: "ok" }, "");
    t.click(SUBMIT);
    expect(stepsOf(t.save().flow)).toEqual(["Remember me", "Accept all cookies", "browser_login", "Sign in (submit)"]);
  });

  it("keeps the sign-in open across a box checked or a key after a show-password toggle", async () => {
    const eye: Field = { tag: "button", type: "button", role: "button", label: "Show password", id: "eye" };
    // R12: the box is checked before the sign-in.
    const checked = await teach(LOGIN, await withVault());
    checked.type({ name: "user" }, "ada");
    checked.type({ name: "pw", type: "password" }, "", "#login", true);
    checked.click(eye);
    checked.check({ name: "remember", type: "checkbox", role: "checkbox" });
    checked.click(SUBMIT);
    expect(stepsOf(checked.session.save([], { overwrite: true }).flow)).toEqual([
      "remember",
      "browser_login",
      "Sign in (submit)",
    ]);
    // R13: Tab goes before it.
    const tabbed = await teach(LOGIN, await withVault());
    tabbed.type({ name: "user" }, "ada");
    tabbed.type({ name: "pw", type: "password" }, "", "#login", true);
    tabbed.click(eye);
    tabbed.key("Tab");
    tabbed.click(SUBMIT);
    expect(stepsOf(tabbed.session.save([], { overwrite: true }).flow)).toEqual([
      "browser_press_key",
      "browser_login",
      "Sign in (submit)",
    ]);
  });

  it("keeps a button about the password that is no toggle, and one that only agrees to terms", async () => {
    // R14: the person went on to reset the password; the page changed.
    const forgot = await teach(LOGIN, await withVault());
    forgot.type({ name: "pw", type: "password" }, "", "#login", true);
    forgot.click({ tag: "button", type: "button", role: "button", label: "Forgot password?", id: "forgot" });
    forgot.go(`${LOGIN}/reset`);
    expect(stepsOf(forgot.session.save([], { overwrite: true }).flow)).toEqual(["browser_login", "Forgot password?"]);
    // Not a cookie banner: held, then kept before the sign-in when the person submits.
    const terms = await teach(LOGIN, await withVault());
    terms.type({ name: "pw", type: "password" }, "", "#login", true);
    terms.click({ tag: "button", type: "button", role: "button", label: "I agree to the terms", id: "terms" });
    terms.click(SUBMIT);
    expect(stepsOf(terms.session.save([], { overwrite: true }).flow)).toEqual([
      "I agree to the terms",
      "browser_login",
      "Sign in (submit)",
    ]);
  });

  it("ends a sign-in without a form at the app's first step (R17)", async () => {
    const t = await teach(LOGIN, await withVault());
    t.type({ name: "user" }, "ada", "");
    t.type({ name: "pw", type: "password" }, "", "", true);
    t.click({ tag: "div", role: "button", label: "Sign in", id: "go-in" }, "");
    t.click({ tag: "button", type: "button", role: "button", label: "Orders", id: "orders" }, "");
    t.type({ name: "q", type: "search" }, "boots", "");
    t.click({ tag: "button", type: "button", role: "button", label: "Filter", id: "filter" }, "");
    t.click({ tag: "button", type: "button", role: "button", label: "Export", id: "export" }, "");
    expect(stepsOf(t.save().flow)).toEqual(["browser_login", "Sign in", "Orders", "q", "Filter", "Export"]);
  });

  it("takes in the user name typed first after the password (R18)", async () => {
    const t = await teach(LOGIN, await withVault());
    t.type({ name: "pw", type: "password" }, "", "#login", true);
    t.type({ name: "user" }, "ada");
    t.click(SUBMIT);
    const { flow, text } = t.save();
    expect(stepsOf(flow)).toEqual(["browser_login", "Sign in (submit)"]);
    expect(text).not.toContain('"ada"');
  });

  it("keeps the sign-in open at Escape in its form, on its fields or not (R19)", async () => {
    for (const on of [
      { name: "pw", type: "password" },
      { name: "remember", type: "checkbox" },
    ]) {
      const t = await teach(LOGIN, await withVault());
      t.type({ name: "user" }, "ada");
      t.type({ name: "pw", type: "password" }, "", "#login", true);
      t.key("Escape", "#login", on);
      t.click(SUBMIT);
      expect(stepsOf(t.session.save([], { overwrite: true }).flow)).toEqual([
        "browser_press_key",
        "browser_login",
        "Sign in (submit)",
      ]);
    }
  });

  it("holds every button of a sign-in with a form until it ends, and keeps the last after it (R22)", async () => {
    const t = await teach(LOGIN, await withVault());
    t.type({ name: "user" }, "ada");
    t.type({ name: "pw", type: "password" }, "", "#login", true);
    t.click({ tag: "button", type: "button", role: "button", label: "Remember me", id: "remember-btn" });
    t.click({ tag: "button", type: "button", role: "button", label: "Help", id: "help" });
    t.click({ tag: "button", type: "button", role: "button", label: "Log in", id: "js-login" });
    t.go("https://shop.example/home");
    expect(stepsOf(t.save().flow)).toEqual(["Remember me", "Help", "browser_login", "Log in"]);
  });

  it("ends the sign-in at Escape outside its form and at a link, which stay after it (R19, R20)", async () => {
    for (const [form, on] of [
      ["#login", null],
      ["#search", { name: "q" }],
    ] as const) {
      const escaped = await teach(LOGIN, await withVault());
      escaped.type({ name: "pw", type: "password" }, "", "#login", true);
      escaped.key("Escape", form, on);
      expect(stepsOf(escaped.session.save([], { overwrite: true }).flow)).toEqual([
        "browser_login",
        "browser_press_key",
      ]);
    }
    const linked = await teach(LOGIN, await withVault());
    linked.type({ name: "pw", type: "password" }, "", "#login", true);
    linked.click({ tag: "a", role: "link", label: "Forgot password?", id: "forgot-link" });
    expect(stepsOf(linked.session.save([], { overwrite: true }).flow)).toEqual(["browser_login", "Forgot password?"]);
  });

  it("takes in later typing only into the fields browser_login fills", async () => {
    const t = await teach(LOGIN, await withVault());
    t.type({ name: "user" }, "ada");
    t.type({ name: "pw", type: "password" }, "", "#login", true);
    t.type({ name: "user" }, "ada2");
    t.type({ name: "user_search" }, "boots");
    const { flow } = t.save();
    expect(stepsOf(flow)).toEqual(["user_search", "browser_login"]);
    expect(flow.params.map((p) => p.default)).toEqual(["boots"]);
  });

  it("leaves the typing of an earlier page, and of another form, as their own steps", async () => {
    const t = await teach(LOGIN, await withVault());
    t.type({ name: "search" }, "shoes", "#search");
    t.type({ name: "user" }, "ada");
    t.click({ tag: "button", role: "button", label: "Next", id: "next" });
    t.go(`${LOGIN}/password`);
    t.type({ name: "pw", type: "password" }, "", "#login", true);
    const { flow } = t.save();
    expect(flow.steps.map((s) => s.tool)).toEqual(["browser_type", "browser_type", "browser_click", "browser_login"]);
    expect(flow.params.map((p) => p.default)).toEqual(["shoes", "ada"]);
  });

  it("starts with the vault's user name typed by hand, as the person's own first step", async () => {
    const t = await teach(LOGIN, await withVault());
    t.type({ name: "user" }, USERNAME);
    t.type({ name: "pw", type: "password" }, "", "#login", true);
    t.key("Enter");
    const { flow, text } = t.save();
    expect(stepsOf(flow)).toEqual(["browser_login", "browser_press_key (submit)"]);
    expect(text).not.toContain(USERNAME);
  });

  it("keeps the person's submit, marked, whatever the vault and the policy say about submitting (F)", async () => {
    const shown = async () => {
      const t = await teach(LOGIN, memorySecretStore());
      t.type({ name: "pw", type: "password" }, "", "#login", true);
      t.key("Enter");
      // The submit ended that sign-in: a password asked again on the same page is a new one.
      t.type({ name: "pw", type: "password" }, "", "#login", true);
      t.click(SUBMIT);
      return stepsOf(t.session.save([], { overwrite: true }).flow);
    };
    await withVault();
    const submits = await shown();
    expect(submits).toEqual(["browser_login", "browser_press_key (submit)", "browser_login", "Sign in (submit)"]);
    writeIdentitySettings("teach", { policy: { autoSubmit: false } }, sb.env);
    expect(await shown()).toEqual(submits);
  });

  it("writes a flow with a sign-in's submit in format 2, and one without in format 1", async () => {
    const t = await teach(LOGIN, await withVault());
    t.type({ name: "pw", type: "password" }, "", "#login", true);
    t.click(SUBMIT);
    expect(t.save().flow.version).toBe(2);
    const plain = await teach("https://shop.example/list");
    plain.key("Tab");
    expect(plain.session.save([], { overwrite: true }).flow.version).toBe(1);
  });

  it("starts at a password field whose text a toggle shows, when no other password field is in sight", async () => {
    const t = await teach(LOGIN, await withVault());
    t.type({ name: "user" }, "ada");
    // The toggle made the field `type=text`: browser_login's selector sees no password field now.
    t.page({ username: 'input[name="user"]' });
    t.type({ name: "password" }, "", "#login", true);
    t.click(SUBMIT);
    expect(stepsOf(t.save().flow)).toEqual(["browser_login", "Sign in (submit)"]);
  });

  it("holds a button of a page without a form instead of taking it for the submit", async () => {
    const t = await teach(LOGIN, await withVault());
    t.type({ name: "user" }, "ada", "");
    t.type({ name: "pw", type: "password" }, "", "", true);
    // A button with no type reads `submit`, but without a form it sends nothing.
    t.click({ tag: "button", role: "button", label: "Sign in", id: "go" }, "");
    t.go("https://shop.example/home");
    expect(stepsOf(t.save().flow)).toEqual(["browser_login", "Sign in"]);
  });

  it("without a form, takes in no user name typed before a button other than a toggle", async () => {
    const t = await teach(LOGIN, await withVault());
    t.type({ name: "user" }, "ada", "");
    t.click({ tag: "button", type: "button", role: "button", label: "Continue", id: "continue" }, "");
    t.type({ name: "pw", type: "password" }, "", "", true);
    t.key("Enter", "", { name: "pw", type: "password" });
    const { flow } = t.save();
    expect(stepsOf(flow)).toEqual(["user", "Continue", "browser_login", "browser_press_key (submit)"]);
  });

  it("says when the vault's values could not be read as teach mode started", async () => {
    await withVault();
    const broken = { ...memorySecretStore(), get: async () => Promise.reject(new Error("locked")) };
    expect((await teach(LOGIN, broken)).session.vaultUnread).toBe(true);
    expect((await teach(LOGIN, await withVault())).session.vaultUnread).toBe(false);
  });
});

describe("a passkey sign-in on a site of the vault", () => {
  /** A teach session on a vault site that holds a passkey, and the passkey requests of its page. */
  async function withPasskey() {
    const store = await withVault();
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    await vaultAddPasskey(
      "teach",
      "shop",
      {
        credentialId: "Y3JlZA==",
        rpId: "shop.example",
        privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
        discoverable: true,
        signCount: 0,
        backup: { eligible: false, state: false },
        origin: "registered",
        label: "turno teach@laptop",
        created: "2026-01-01T00:00:00.000Z",
      },
      { env: sb.env, store },
    );
    const t = await teach(LOGIN, store);
    const inner = t.session as unknown as {
      report(p: Page, r: unknown): void;
      passkeyReport(p: Page, frameUrl: string, top: boolean, r: PasskeyReport): void;
    };
    const page = (t.session as unknown as { lastPage: Page }).lastPage;
    let n = 0;
    return {
      ...t,
      /** A click on a button outside any form, `ago` ms before now. */
      clickAt: (label: string, ago = 0) =>
        inner.report(page, {
          kind: "click",
          url: LOGIN,
          at: Date.now() - ago,
          el: seen({ tag: "button", type: "button", role: "button", label, id: label.toLowerCase() }, ""),
        }),
      /** A passkey request of the page that starts and succeeds. */
      ask: (op: "get" | "create", { top = true, mediation }: { top?: boolean; mediation?: string } = {}) => {
        const id = `r${++n}`;
        const start = { id, op, phase: "start", publicKey: true, ...(mediation ? { mediation } : {}) } as const;
        inner.passkeyReport(page, LOGIN, top, start);
        inner.passkeyReport(page, LOGIN, top, { id, op, phase: "settle", ok: true });
      },
      steps: () => stepsOf(t.session.save([], { overwrite: true }).flow),
    };
  }

  it("folds in only the click that started it, and keeps every other click", async () => {
    const t = await withPasskey();
    t.clickAt("Use a passkey");
    t.ask("get");
    expect(t.steps()).toEqual(["browser_login"]);
    expect(t.session.save([], { overwrite: true }).flow.steps[0]!.args).toEqual({ site: "shop", method: "passkey" });

    // Autofill, a click long before, a request from a frame, and a registration keep the click.
    t.clickAt("Accept cookies");
    t.ask("get", { mediation: "conditional" });
    t.clickAt("Remember me", 10_000);
    t.ask("get");
    t.clickAt("Continue");
    t.ask("get", { top: false });
    t.clickAt("Add a passkey");
    t.ask("create");
    expect(t.steps()).toEqual([
      "browser_login",
      "Accept cookies",
      "browser_login",
      "Remember me",
      "browser_login",
      "Continue",
      "browser_login",
      "Add a passkey",
    ]);
  });

  it("is no step under a policy whose passkey.userVerification is person, which keeps the click", async () => {
    writeIdentitySettings("teach", { policy: { passkey: { userVerification: "person" } } }, sb.env);
    const t = await withPasskey();
    t.clickAt("Use a passkey");
    t.ask("get");
    expect(t.steps()).toEqual(["Use a passkey"]);
  });
});

describe("a taught sign-in at replay", () => {
  /**
   * browser_replay of `flow` on a stand-in sign-in page whose fields are in a form or not, at
   * `url`; the stock tools it called, in order.
   */
  async function replay(flow: Flow, store: ReturnType<typeof memorySecretStore>, inForm = true, url = LOGIN) {
    writeFlow("teach", flow, sb.env);
    const called: string[] = [];
    const field = {
      count: async () => 1,
      fill: async () => {},
      evaluate: async () => inForm,
      press: async () => void called.push("Enter (browser_login)"),
    };
    const frame = {
      url: () => url,
      locator: (selector: string) => ({
        filter: () => ({ first: () => (selector === LOGIN_SELECTORS.code ? { count: async () => 0 } : field) }),
      }),
    };
    const page = { url: () => url, frames: () => [frame], waitForLoadState: async () => {} };
    const ok = { safeParse: () => ({ success: true }) };
    const stock = {
      schemas: new Map([
        ["browser_press_key", ok],
        ["browser_click", ok],
      ]),
      formatError: String,
      call: async (name: string, args: Record<string, unknown>) => {
        if (name !== "browser_snapshot") called.push(`${name} ${JSON.stringify(args)}`);
        return { content: [{ type: "text", text: `### Page\n- Page URL: ${url}` }] };
      },
      page: async () => ({ url, title: "Sign in" }),
      currentPage: () => page,
    };
    const ctx = {
      config: {},
      stock,
      vault: {
        identity: { id: "teach", env: sb.env },
        redactor: new Redactor(),
        guard: { mark: () => {}, markFields: async () => {} },
        store,
      },
    };
    const result = await replayTool().handle(ctx as never, { flow: flow.name, snapshot: false });
    const text = result.content.map((c) => (c as { text?: string }).text ?? "").join("\n");
    return { called, text, error: result.isError === true };
  }

  const taught = (submit: FlowStep): Flow => ({
    version: 2,
    name: "sign-in",
    identity: "teach",
    created: "2026-01-01T00:00:00.000Z",
    updated: "2026-01-01T00:00:00.000Z",
    params: [],
    steps: [
      { tool: "browser_login", args: { site: "shop" } },
      { ...submit, signInSubmit: true },
      { tool: "browser_press_key", args: { key: "Tab" } },
    ],
  });
  const enter = taught({ tool: "browser_press_key", args: { key: "Enter" } });
  const click = taught({ tool: "browser_click", args: {} });

  it("skips the person's submit when browser_login submitted the form, and runs it when not", async () => {
    const store = await withVault();
    const submitted = await replay(enter, store);
    expect(submitted.error).toBe(false);
    expect(submitted.called).toEqual(["Enter (browser_login)", 'browser_press_key {"key":"Tab"}']);
    expect(submitted.text).toContain(
      "2. browser_press_key Enter (the sign-in's submit): skipped (browser_login submitted the form)",
    );

    vaultSetSubmit("teach", "confirm", { env: sb.env });
    const confirmed = await replay(enter, store);
    expect(confirmed.error).toBe(false);
    expect(confirmed.called).toEqual(['browser_press_key {"key":"Enter"}', 'browser_press_key {"key":"Tab"}']);
  });

  it("without a form, skips the person's Enter after browser_login's, but runs a click", async () => {
    const store = await withVault();
    expect((await replay(enter, store, false)).called).toEqual([
      "Enter (browser_login)",
      'browser_press_key {"key":"Tab"}',
    ]);
    const clicked = await replay(click, store, false);
    expect(clicked.text).toContain("2. browser_click (the sign-in's submit): ok");
    expect(clicked.called).toEqual(["Enter (browser_login)", "browser_click {}", 'browser_press_key {"key":"Tab"}']);
  });

  it("after a sign-in that failed, says to submit it by hand and to go on after its submit", async () => {
    const failed = await replay(enter, await withVault(), true, "https://other.example/login");
    expect(failed.error).toBe(true);
    expect(failed.text).toContain(
      'Do step 1 yourself on the page below and submit it (step 2), then continue with browser_replay {"flow": "sign-in", "from": 3}',
    );
  });
});
