import type { Frame, JSHandle, Locator, Page } from "patchright-core";
import { VaultError, type VaultSite } from "./vault.js";

/**
 * The extra named fields of a vault site (a PIN, an account code, a profile to choose), as
 * `browser_login` finds, checks and fills them. Like the username, a value goes only into a field
 * of the site's own origins. A secret field (the default) goes only into a password input or a
 * phone-number input (`type="tel"`, which many sites use for a PIN on a phone keypad); a
 * choice (`--field <name>:choice`) into a select (by an option's value or its label), a text input
 * or a textarea. A search box is never one.
 *
 * Found by name, a field is one whose name or id holds the field's name as a whole token
 * (`staff_pin`, `staffPin`, `pin-code`), whose autocomplete lists it, or whose label, aria-label or
 * placeholder holds it as a whole word; it must be in the same form as the password `browser_login`
 * fills (else the username, else the code; or, like that field, in no form), not in a
 * neighbouring form of the page (a "change your PIN" form), and not be one of those fields. A
 * field the model names by ref must be in that form too. With none of them on the page, it must
 * be in a form with a password input when the frame has one. A secret goes into a tel input only
 * when that input itself carries the field's name, found or named by ref alike, and never when
 * its autocomplete says it is a phone number or a postal code (`tel`, `tel-*`, `postal-code`),
 * so a contact phone is never one, in a page with no form too. Two matches are refused: the model names the
 * field by ref instead.
 */

const CHOICE_TYPES = new Set(["text", "email", "tel", "number", "url"]);
/** The inputs a secret field goes into: what a page shows as dots, or a PIN on a phone keypad. */
const SECRET_TYPES = new Set(["password", "tel"]);

/** What an element is, to check it before a value goes in. */
interface Described {
  tag: string;
  type: string;
  multiple: boolean;
  origin: string;
  /** Inside a search form or landmark. */
  search: boolean;
  /** The tokens of its `autocomplete`, lowercase. */
  autocomplete: string[];
}

async function describe(locator: Locator): Promise<Described | undefined> {
  return await locator
    .evaluate(
      (el) => ({
        tag: el.tagName.toLowerCase(),
        type: ((el as HTMLInputElement).type || "text").toLowerCase(),
        multiple: (el as HTMLSelectElement).multiple === true,
        origin: el.ownerDocument.location.origin,
        search: !!el.closest('[role="search" i], search, form[role="search" i]'),
        autocomplete: (el.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/).filter(Boolean),
      }),
      undefined,
      { timeout: 2_000 },
    )
    .catch(() => undefined);
}

/** Why `d` cannot take the field, or undefined. */
function misfit(d: Described, choice: boolean): string | undefined {
  const what = d.tag === "input" ? `an input of type ${d.type}` : `a ${d.multiple ? "multiple " : ""}${d.tag}`;
  if (d.search || d.type === "search") return "a search field";
  if (!choice) {
    // What the page itself calls a phone number or a postal code is never a PIN, whatever its
    // label says ("Contact PIN", a postal "PIN code").
    if (d.type === "tel" && d.autocomplete.some((t) => t === "tel" || t.startsWith("tel-") || t === "postal-code"))
      return `a tel input with autocomplete ${d.autocomplete.join(" ")} (a phone number or postal code), not a password or tel input for a secret`;
    return d.tag === "input" && SECRET_TYPES.has(d.type) ? undefined : `${what}, not a password or tel input`;
  }
  if (d.tag === "select") return d.multiple ? what : undefined;
  if (d.tag === "textarea") return undefined;
  return d.tag === "input" && CHOICE_TYPES.has(d.type) ? undefined : `${what}, not a select or a text field`;
}

/**
 * The indexes, among a frame's `input, select, textarea` elements, of those that carry `name` by
 * the rules above (in the page: no value goes in or out).
 */
function matching(
  els: Element[],
  arg: { name: string; anchored: boolean; form: Element | null; anyForm?: boolean },
): number[] {
  const { name } = arg;
  const words = (text: string | null | undefined): string[] =>
    (text ?? "")
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean);
  const target = words(name).join(" ");
  const holds = (text: string | null | undefined) => {
    const w = words(text);
    const n = target.split(" ").length;
    for (let i = 0; i + n <= w.length; i++) if (w.slice(i, i + n).join(" ") === target) return true;
    return false;
  };
  const doc = els[0]?.ownerDocument;
  const signIn = doc
    ? [...doc.querySelectorAll("form")].filter((f) => f.querySelector('input[type="password" i]'))
    : [];
  const out: number[] = [];
  els.forEach((el, i) => {
    const input = el as HTMLInputElement;
    const form = input.form ?? el.closest("form");
    if (!arg.anyForm && (arg.anchored ? form !== arg.form : signIn.length && !(form && signIn.includes(form)))) return;
    const labels = [...(input.labels ?? [])].map((l) => l.textContent);
    if (
      holds(el.getAttribute("name")) ||
      holds(el.id) ||
      (el.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/).includes(name) ||
      holds(el.getAttribute("aria-label")) ||
      holds(el.getAttribute("placeholder")) ||
      labels.some(holds)
    )
      out.push(i);
  });
  return out;
}

/** True when two locators find the same element (false across frames). */
export async function same(a: Locator, b: Locator): Promise<boolean> {
  const handle = await b.elementHandle({ timeout: 1_000 }).catch(() => null);
  if (!handle) return false;
  try {
    return await a.evaluate((el, other) => el === other, handle, { timeout: 1_000 });
  } catch {
    return false; // another frame: not the same element
  } finally {
    await handle.dispose().catch(() => {});
  }
}

/** The one visible field of the allowed frames that carries `name`; undefined when none does. */
async function findExtra(
  frames: Frame[],
  name: string,
  choice: boolean,
  taken: Locator[],
  scope: Scope | undefined,
): Promise<Locator | undefined> {
  const found: Locator[] = [];
  for (const frame of scope ? [scope.frame] : frames) {
    const all = frame.locator("input, select, textarea");
    const arg = { name, anchored: !!scope, form: scope?.form ?? null };
    const indexes = await all.evaluateAll(matching, arg).catch(() => [] as number[]);
    for (const i of indexes) {
      const locator = all.nth(i);
      if (!(await locator.isVisible().catch(() => false))) continue;
      const d = await describe(locator);
      if (!d || misfit(d, choice)) continue;
      let isTaken = false;
      for (const t of taken) if (await same(locator, t)) isTaken = true;
      if (!isTaken) found.push(locator);
    }
  }
  if (found.length > 1)
    throw new VaultError(
      `${found.length} fields of the page match the ${name}; take a snapshot and pass the right one's ref in fields (for example {"${name}": "e12"})`,
    );
  return found[0];
}

/** The form (or none) and frame of the field `browser_login` fills first: extra fields are looked for there. */
interface Scope {
  frame: Frame;
  form: JSHandle<Element | null>;
}

async function scopeOf(anchor: Locator, frames: Frame[]): Promise<Scope | undefined> {
  const handle = await anchor.elementHandle({ timeout: 2_000 }).catch(() => null);
  if (!handle) return undefined;
  const frame = await handle.ownerFrame();
  await handle.dispose().catch(() => {});
  if (!frame || !frames.includes(frame)) return undefined;
  const form = await anchor
    .evaluateHandle((el) => (el as HTMLInputElement).form ?? el.closest("form"), undefined, { timeout: 2_000 })
    .catch(() => undefined);
  return form ? { frame, form: form as JSHandle<Element | null> } : undefined;
}

/** A field the model named for `name`: a snapshot ref or a selector, checked like a found one. */
async function namedExtra(
  page: Page,
  target: string,
  name: string,
  site: VaultSite,
  choice: boolean,
  scope: Scope | undefined,
): Promise<Locator> {
  const locator = (/^(f\d+)?e\d+$/.test(target) ? page.getByRef(target) : page.locator(target)).first();
  const d = await describe(locator);
  if (!d) throw new VaultError(`the ${name} field ${target} is not on the page; take a new snapshot`);
  const why = misfit(d, choice);
  if (why)
    throw new VaultError(
      `${target} is ${why}; the ${name} goes only into ${choice ? "a select or a text field" : "a password or tel input, since it is a secret (store it with --field " + name + ":choice if it is not)"}`,
    );
  if (!site.origins.includes(d.origin))
    throw new VaultError(
      `${target} is in a frame of ${d.origin}, not one of the site's origins (${site.origins.join(", ")})`,
    );
  // Like a found one, it belongs to the sign-in form: a contact phone elsewhere on the site is not
  // where a PIN goes, nor a form to change it.
  if (scope) {
    const inForm = await locator
      .evaluate((el, form) => ((el as HTMLInputElement).form ?? el.closest("form")) === form, scope.form, {
        timeout: 2_000,
      })
      .catch(() => false);
    if (!inForm)
      throw new VaultError(
        `${target} is not in the form of the password (or username) browser_login fills; the ${name} goes only into a field of that form`,
      );
  }
  // A tel input is also a contact phone: it takes a secret only when it says it is this field.
  if (!choice && d.type === "tel") {
    const says = await locator
      .evaluateAll(matching, { name, anchored: false, form: null, anyForm: true })
      .catch(() => [] as number[]);
    if (!says.length) throw new VaultError(`${target} is ${TEL_RULE(name)}`);
  }
  return locator;
}

/** Why a tel input is refused, worded the same in every message that asks for a ref. */
const TEL_RULE = (name: string) =>
  `a tel input whose name, id, label, aria-label or placeholder does not say "${name}"; a secret goes into a tel input only when the field says it is the ${name} and its autocomplete is not tel, tel-* or postal-code (a contact phone is not), so pass a password input's ref, or ask the person to type it`;

/** How to name a field `browser_login` did not find, in the words `namedExtra` checks a ref by. */
export function refHint(secret: boolean): string {
  return secret
    ? "pass its ref in fields: a password input, or a tel input that says the field's name"
    : "pass its ref in fields";
}

/**
 * The password input that follows `anchor` in the anchor's own form (or, when the anchor is in
 * no form, among the inputs in no form), skipping `skip`: where the password goes when the first
 * password input of the form took a PIN. `undefined` when the form has no other one.
 */
export async function nextPassword(anchor: Locator, frames: Frame[], skip: Locator[]): Promise<Locator | undefined> {
  const scope = await scopeOf(anchor, frames);
  if (!scope) return undefined;
  try {
    const all = scope.frame.locator('input[type="password" i]');
    const indexes = await all
      .evaluateAll(
        (els, form) =>
          els.flatMap((el, i) => (((el as HTMLInputElement).form ?? el.closest("form")) === form ? [i] : [])),
        scope.form,
      )
      .catch(() => [] as number[]);
    for (const i of indexes) {
      const locator = all.nth(i);
      if (!(await locator.isVisible().catch(() => false))) continue;
      let skipped = false;
      for (const t of skip) if (await same(locator, t)) skipped = true;
      if (!skipped) return locator;
    }
    return undefined;
  } finally {
    await scope.form.dispose().catch(() => {});
  }
}

/** An extra field found on the page, and whether it is a select. */
export interface ExtraField {
  name: string;
  locator: Locator;
  select: boolean;
}

/**
 * The page fields of the site's extra fields, in the order they were stored: the ones the model
 * named (`given`, by field name), else the ones found by name. `missing` lists those found nowhere.
 * A name the site does not hold is an error, so a typo is not taken for "not on this page".
 */
export async function extraFields(
  page: Page,
  frames: Frame[],
  site: VaultSite,
  siteKey: string,
  given: Record<string, string> | undefined,
  /** The username, password or code field the tool fills, whose form the extra fields share. */
  anchor?: Locator,
  /** Fields already taken (the username and code): never an extra field. */
  taken: Locator[] = [],
): Promise<{ found: ExtraField[]; missing: string[] }> {
  for (const name of Object.keys(given ?? {}))
    if (!site.fields.includes(name))
      throw new VaultError(
        `"${siteKey}" has no field "${name}" in the vault; ${site.fields.length ? `its fields: ${site.fields.join(", ")}` : "it holds no extra fields"}`,
      );
  const found: ExtraField[] = [];
  const missing: string[] = [];
  // Only a site with extra fields needs the anchor's form (found ones and refs are checked by it).
  const scope = anchor && site.fields.length ? await scopeOf(anchor, frames) : undefined;
  try {
    for (const name of site.fields) {
      const target = given?.[name];
      const choice = site.choices.includes(name);
      const locator = target
        ? await namedExtra(page, target, name, site, choice, scope)
        : await findExtra(frames, name, choice, [...taken, ...found.map((f) => f.locator)], scope);
      if (!locator) {
        missing.push(name);
        continue;
      }
      const d = await describe(locator);
      found.push({ name, locator, select: d?.tag === "select" });
    }
  } finally {
    await scope?.form.dispose().catch(() => {});
  }
  return { found, missing };
}

/** Fills one extra field: a select by the option whose value or label is the stored value. */
export async function fillExtra(field: ExtraField, value: string, typed: Locator): Promise<void> {
  if (field.select) await field.locator.selectOption([{ value }, { label: value }], { timeout: 5_000 });
  else await typed.fill(value, { timeout: 5_000 });
}
