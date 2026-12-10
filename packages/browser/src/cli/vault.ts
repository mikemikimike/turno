import {
  type Command,
  DRY_RUN,
  type Io,
  JSON_FLAG,
  type Sub,
  bool,
  emit,
  fail,
  flagsOf,
  group,
  jsonOutput,
  needsAnswer,
  nextStep,
  noInputReason,
  parseFlags,
  readHidden,
  readStdinText,
  readVisible,
  stdinIsTty,
  str,
} from "turno-core/cli";
import type { Ctx, VaultInput } from "./context.js";
import { PASSKEY_EXPORT_FLAGS, PASSKEY_EXPORT_SYNOPSIS, exportPassword, passkeyExport } from "./vault-export.js";

/**
 * `vault`: the credential vault of a browser identity. Values go
 * from a hidden prompt or stdin straight to turno-browser, which keeps them in the secret store;
 * nothing here prints, logs or passes one as an argument.
 */

/** `vault list --json`. */
const VAULT_JSON = jsonOutput(["identity", "submit", "sites"]);

export const terminalInput: VaultInput = {
  isTty: stdinIsTty,
  hidden: readHidden,
  visible: readVisible,
  stdin: readStdinText,
};

const ADD_FLAGS = {
  url: { type: "string", multiple: true },
  "username-stdin": { type: "boolean" },
  username: { type: "string" },
  totp: { type: "boolean" },
  field: { type: "string", multiple: true },
  ...DRY_RUN,
} as const;

export function ids(c: Ctx, io: Io, args: string[], count: number, usage: string): string[] {
  const mod = c.api;
  const words = args.slice(0, count);
  if (words.length < count || words.some((w) => !w)) return fail(`usage: ${c.names.browser} vault ${usage}`);
  try {
    mod.assertIdentityId(words[0]!);
  } catch (err) {
    return fail((err as Error).message);
  }
  if (!mod.identityExists(words[0]!, io.env))
    return fail(`browser identity "${words[0]}" does not exist (${c.names.browser} add ${words[0]})`);
  return words;
}

async function add(c: Ctx, args: string[], io: Io, input: VaultInput): Promise<number> {
  const mod = c.api;
  const p = parseFlags(args, ADD_FLAGS, 2);
  const [id, site] = ids(
    c,
    io,
    p.positionals,
    2,
    "add <identity> <site> --url <sign-in page> [--username-stdin] [--totp] [--field <name>]...",
  );
  const urls = (p.values.url as string[] | undefined) ?? [];
  if (!urls.length) return fail("give the sign-in page with --url (for example --url https://github.com/login)");
  const withTotp = bool(p, "totp");
  // Only the names of the extra fields are arguments; their values are asked or piped.
  // `--field <name>` is a secret (a PIN, a key); `--field <name>:choice` is not (a profile to pick).
  const specs = (p.values.field as string[] | undefined) ?? [];
  const badKind = specs.find((f) => /:/.test(f) && !/:(secret|choice)$/.test(f));
  if (badKind) return fail(`--field ${badKind}: the kind after the name is secret (the default) or choice`);
  const fieldNames = specs.map((f) => f.replace(/:(secret|choice)$/, ""));
  const choices = specs.filter((f) => f.endsWith(":choice")).map((f) => f.replace(/:choice$/, ""));
  const twice = fieldNames.find((n, i) => fieldNames.indexOf(n) !== i);
  if (twice) return fail(`--field ${twice} is given twice`);
  if (bool(p, "dry-run")) {
    const extra = fieldNames.length ? `, the field${fieldNames.length === 1 ? "" : "s"} ${fieldNames.join(", ")}` : "";
    io.out(
      `(dry run) would store a username, a password${withTotp ? ", a TOTP secret" : ""}${extra} for ${site} in browser identity "${id}"`,
    );
    return 0;
  }
  let username = str(p, "username");
  const usernameStdin = bool(p, "username-stdin");
  if (usernameStdin && username !== undefined) return fail("give either --username-stdin or --username, not both");
  // Any user of the machine reads another's argv (ps, /proc), so a username given there is kept
  // for the scripts that pass it, with a warning; a pipe or the prompt keeps it out.
  if (username !== undefined)
    io.err(
      "warning: --username puts the username in the process list, where other users of this machine can read it; pipe it on the first line of stdin with --username-stdin, or leave it out on a terminal to be asked",
    );
  let password: string;
  let totp: string | undefined;
  const fields: Record<string, string> = {};
  if (input.isTty()) {
    if (usernameStdin)
      return fail("--username-stdin reads a pipe; on a terminal leave it out and answer the prompt for the username");
    // Hidden prompts wait for a person: never with --no-input or inside an agent session.
    if (noInputReason(io.env))
      needsAnswer(`${c.names.subject}vault add`, "the username and password on stdin (--username-stdin)", {
        env: io.env,
        tty: true,
        program: c.names.program,
      });
    username ??= await input.visible(`Username for ${site}: `);
    password = await input.hidden(`Password for ${site} (input hidden): `);
    if (withTotp) totp = await input.hidden("TOTP secret or otpauth:// URI (input hidden): ");
    for (const name of fieldNames)
      fields[name] = choices.includes(name)
        ? await input.visible(`${name} for ${site}: `)
        : await input.hidden(`${name} for ${site} (input hidden): `);
  } else {
    if (!usernameStdin && username === undefined)
      return fail(
        "from a pipe, give --username-stdin and put the username on the first line of stdin, before the password",
      );
    const lines = (await input.stdin()).split(/\r?\n/);
    if (usernameStdin) {
      username = lines.shift()?.trim() ?? "";
      if (!username)
        return fail("the username is empty (the first line of stdin with --username-stdin); nothing was stored");
    }
    password = lines[0] ?? "";
    if (withTotp) totp = lines[1]?.trim() || undefined;
    if (withTotp && !totp)
      return fail(
        `--totp reads the TOTP secret from the ${usernameStdin ? "third" : "second"} line of stdin, and it is empty`,
      );
    const first = (withTotp ? 2 : 1) + (usernameStdin ? 1 : 0);
    for (const [i, name] of fieldNames.entries()) {
      const value = lines[(withTotp ? 2 : 1) + i] ?? "";
      if (!value) return fail(`the field ${name} (line ${first + i + 1} of stdin) is empty; nothing was stored`);
      fields[name] = value;
    }
  }
  if (!password) return fail("the password is empty; nothing was stored");
  const entry = await mod.vaultAdd(
    id!,
    site!,
    {
      urls,
      username: username ?? "",
      password,
      ...(totp ? { totp } : {}),
      ...(fieldNames.length ? { fields } : {}),
      ...(choices.length ? { choices } : {}),
    },
    { env: io.env },
  );
  const stored = ["username", "password", ...(entry.totp ? ["TOTP secret"] : []), ...(entry.fields ?? [])];
  io.out(
    `stored the credentials of ${entry.site} for browser identity "${id}" (${stored.join(", ")}) in the secret store`,
  );
  io.out(`origins: ${entry.origins.join(", ")}`);
  nextStep(
    io,
    `an agent on browser-${id} signs in with the browser_login tool (site "${entry.site}") on that sign-in page`,
    { enabled: (env) => c.host.hints?.(env) ?? true },
  );
  return 0;
}

async function list(c: Ctx, args: string[], io: Io): Promise<number> {
  const mod = c.api;
  const p = parseFlags(args, JSON_FLAG, 1);
  const [id] = ids(c, io, p.positionals, 1, "list <identity> [--json]");
  const info = await mod.vaultList(id!, { env: io.env });
  if (bool(p, "json")) {
    emit(io, p, VAULT_JSON, info);
    return 0;
  }
  io.out(
    `browser identity "${id}": ${info.submit === "auto" ? "browser_login submits the form itself" : "browser_login fills, the agent clicks sign in"} (${c.names.browser} vault submit ${id} auto|confirm)`,
  );
  if (!info.sites.length) {
    io.out(`No credentials yet. Add some with \`${c.names.browser} vault add ${id} <site> --url <sign-in page>\`.`);
    return 0;
  }
  const width = Math.max(...info.sites.map((s) => s.site.length));
  const kinds = info.sites.map((s) =>
    [
      ...(s.password ? ["password"] : []),
      ...(s.totp ? ["totp"] : []),
      ...(s.fields ?? []).map((f) => (s.choices?.includes(f) ? `${f}:choice` : f)),
      ...(s.passkeys ? [`${s.passkeys} passkey${s.passkeys === 1 ? "" : "s"}`] : []),
    ].join("+"),
  );
  const kindWidth = Math.max(...kinds.map((k) => k.length));
  info.sites.forEach((s, i) => {
    const state = s.stored ? "" : "  MISSING from the secret store";
    io.out(`${s.site.padEnd(width)}  ${kinds[i]!.padEnd(kindWidth)}  ${s.origins.join(", ")}${state}`);
  });
  return info.sites.every((s) => s.stored) ? 0 : 1;
}

async function remove(c: Ctx, args: string[], io: Io): Promise<number> {
  const mod = c.api;
  const p = parseFlags(args, DRY_RUN, 2);
  const [id, site] = ids(c, io, p.positionals, 2, "remove <identity> <site> [--dry-run]");
  if (bool(p, "dry-run")) {
    io.out(`(dry run) would delete the credentials of ${site} from browser identity "${id}"`);
    return 0;
  }
  if (!(await mod.vaultRemove(id!, site!, { env: io.env }))) {
    io.out(`browser identity "${id}" has no credentials for ${site}`);
    return 1;
  }
  io.out(`removed the credentials of ${site} from browser identity "${id}"`);
  return 0;
}

function submit(c: Ctx, args: string[], io: Io): number {
  const mod = c.api;
  const p = parseFlags(args, DRY_RUN, 2);
  const [id, mode] = ids(c, io, p.positionals, 2, "submit <identity> <confirm|auto>");
  if (mode !== "confirm" && mode !== "auto")
    return fail(`submit takes "confirm" (the agent clicks sign in) or "auto" (browser_login submits), not "${mode}"`);
  if (bool(p, "dry-run")) {
    io.out(`(dry run) would set browser_login of "${id}" to ${mode}`);
    return 0;
  }
  mod.vaultSetSubmit(id!, mode, { env: io.env });
  io.out(
    mode === "auto"
      ? `browser_login now submits the sign-in form itself for "${id}"`
      : `browser_login now only fills the form for "${id}"; the agent clicks sign in`,
  );
  return 0;
}

/** `vault passkey list --json`. */
const PASSKEY_JSON = jsonOutput(["identity", "site", "passkeys"]);

const PASSKEY_ADD_FLAGS = {
  url: { type: "string" },
  label: { type: "string" },
  force: { type: "boolean" },
  ...DRY_RUN,
} as const;

async function passkeyAdd(c: Ctx, args: string[], io: Io): Promise<number> {
  const p = parseFlags(args, PASSKEY_ADD_FLAGS, 2);
  const [id, site] = ids(
    c,
    io,
    p.positionals,
    2,
    "passkey add <identity> <site> [--url <page>] [--label <label>] [--force]",
  );
  const label = str(p, "label") ?? c.api.passkeyLabel(id!);
  if (bool(p, "dry-run")) {
    io.out(
      `(dry run) would open browser identity "${id}" in a window to add a passkey labelled "${label}" for ${site}`,
    );
    return 0;
  }
  io.out(
    `A window of browser identity "${id}" opens on ${site}: sign in another way than a passkey (the site's own sign-in with a passkey does nothing in that window), open the site's security settings and add a passkey (name it "${label}" if the site asks). No passkey dialog appears: the passkey is stored when the site creates it, and the window closes then.`,
  );
  const url = str(p, "url");
  const done = await c.api.vaultPasskeyAdd(id!, site!, {
    env: io.env,
    label,
    force: bool(p, "force"),
    ...(url ? { url } : {}),
    onProblem: (message) => io.err(message),
  });
  if (!done.stored) return fail(`no passkey was stored: ${done.problem}`);
  io.out(
    `stored the passkey "${done.stored.label}" for ${site} (relying party ${done.stored.rpId}) in browser identity "${id}"`,
  );
  if (bool(p, "force"))
    io.out("The passkey it replaced stays registered on the site: remove it there, on its security page.");
  nextStep(io, `an agent on browser-${id} signs in with it: browser_login (site "${site}")`, {
    enabled: (env) => c.host.hints?.(env) ?? true,
  });
  return 0;
}

async function passkeyList(c: Ctx, args: string[], io: Io): Promise<number> {
  const p = parseFlags(args, JSON_FLAG, 2);
  const [id, site] = ids(c, io, p.positionals, 2, "passkey list <identity> <site> [--json]");
  const passkeys = await c.api.vaultPasskeys(id!, site!, { env: io.env });
  if (bool(p, "json")) {
    emit(io, p, PASSKEY_JSON, { identity: id, site, passkeys });
    return 0;
  }
  if (!passkeys.length) {
    io.out(`${site} holds no passkey in browser identity "${id}" (${c.names.browser} vault passkey add ${id} ${site})`);
    return 0;
  }
  const width = Math.max(...passkeys.map((k) => k.label.length));
  for (const k of passkeys) {
    const when = `${k.origin} ${k.created.slice(0, 10)}${k.machine ? ` on ${k.machine}` : ""}`;
    const used = k.lastUsed ? `last used ${k.lastUsed.slice(0, 10)}` : "never used";
    io.out(
      `${k.label.padEnd(width)}  ${k.rpId}  ${k.userName ?? ""}${k.userName ? "  " : ""}${when}, ${used}${k.revoked ? "  REVOKED by the site" : ""}`,
    );
  }
  return 0;
}

const PASSKEY_RM_FLAGS = { label: { type: "string" }, all: { type: "boolean" }, ...DRY_RUN } as const;

async function passkeyRemove(c: Ctx, args: string[], io: Io): Promise<number> {
  const p = parseFlags(args, PASSKEY_RM_FLAGS, 2);
  const [id, site] = ids(c, io, p.positionals, 2, "passkey rm <identity> <site> (--label <label> | --all)");
  const label = str(p, "label");
  const all = bool(p, "all");
  if (!label === !all) return fail("give either --label <label> (see vault passkey list) or --all");
  if (bool(p, "dry-run")) {
    io.out(
      `(dry run) would delete ${all ? "every passkey" : `the passkey "${label}"`} of ${site} from browser identity "${id}"`,
    );
    return 0;
  }
  const done = await c.api.vaultRemovePasskeys(id!, site!, all ? { all: true } : { label: label! }, { env: io.env });
  if (!done.removed.length) {
    io.out(`${site} holds no passkey ${all ? "" : `labelled "${label}" `}in browser identity "${id}"`);
    return 1;
  }
  io.out(`removed ${done.removed.map((l) => `"${l}"`).join(", ")} from ${site} in browser identity "${id}"`);
  if (done.siteRemoved) io.out(`${site} held nothing else, so it is no longer in the vault`);
  io.out("The site still lists the passkey: remove it there too, on its security page.");
  return 0;
}

const PASSKEY_IMPORT_FLAGS = {
  from: { type: "string" },
  format: { type: "string" },
  "password-stdin": { type: "boolean" },
  ...DRY_RUN,
} as const;

async function passkeyImport(c: Ctx, args: string[], io: Io, input: VaultInput): Promise<number> {
  const p = parseFlags(args, PASSKEY_IMPORT_FLAGS, 2);
  const [id, site] = ids(
    c,
    io,
    p.positionals,
    2,
    "passkey import <identity> <site> --from <file> --format bitwarden|keepassxc [--password-stdin]",
  );
  const file = str(p, "from");
  const format = str(p, "format");
  if (!file) return fail("give the export file with --from <file>");
  if (format !== "bitwarden" && format !== "keepassxc") return fail("give --format bitwarden or --format keepassxc");
  if (bool(p, "dry-run")) {
    io.out(`(dry run) would import the passkeys of ${site} from ${file} (${format}) into browser identity "${id}"`);
    return 0;
  }
  if (format === "keepassxc" && bool(p, "password-stdin"))
    return fail(
      "--password-stdin is for a password-protected bitwarden export: a KeePassXC passkey file has no password",
    );
  // Asked only when the file is a password-protected Bitwarden export.
  let asked = false;
  const password = () => {
    asked = true;
    return exportPassword(c, io, input, {
      fromStdin: bool(p, "password-stdin"),
      confirm: false,
      command: "vault passkey import",
    });
  };
  const done = await c.api.vaultImportPasskeys(id!, site!, {
    file,
    format,
    ...(format === "bitwarden" ? { password } : {}),
    env: io.env,
  });
  for (const k of done.stored) io.out(`stored "${k.label}" (relying party ${k.rpId}) for ${site}`);
  for (const why of done.skipped) io.out(`not stored: ${why}`);
  if (done.others)
    io.out(
      `${done.others} passkey${done.others === 1 ? "" : "s"} of other sites in the file ${done.others === 1 ? "was" : "were"} left out`,
    );
  if (!done.stored.length && !done.skipped.length) io.out(`the file holds no passkey for ${site}`);
  io.out(
    asked
      ? `${file} holds private keys under its password: delete it now that it is imported (${c.names.program} kept no copy).`
      : `${file} holds private keys in the clear: delete it now (${c.names.program} kept no copy).`,
  );
  return done.stored.length ? 0 : 1;
}

/** The `vault passkey` group. */
function passkeyGroup(
  c: Ctx,
  wrap: (run: (c: Ctx, args: string[], io: Io) => Promise<number>) => Sub["run"],
  input: VaultInput,
): Command {
  const b = c.names.browser;
  const subs: Record<string, Sub> = {
    add: {
      summary: "open the identity in a window, where you add a passkey on the site; it is stored in the vault",
      synopsis: "<identity> <site> [--url <page>] [--label <label>] [--force] [--dry-run]",
      flags: flagsOf(PASSKEY_ADD_FLAGS),
      run: wrap(passkeyAdd),
    },
    list: {
      summary: "a site's passkeys: label, relying party, when and where made, last use (never a key)",
      synopsis: "<identity> <site> [--json]",
      flags: ["--json"],
      json: PASSKEY_JSON,
      run: wrap(passkeyList),
    },
    rm: {
      summary: "delete passkeys from the vault (the site still lists them)",
      synopsis: "<identity> <site> (--label <label> | --all) [--dry-run]",
      flags: flagsOf(PASSKEY_RM_FLAGS),
      run: wrap(passkeyRemove),
    },
    remove: { summary: "same as rm", hidden: true, run: wrap(passkeyRemove) },
    import: {
      summary:
        "store a site's passkeys from a Bitwarden JSON export (password-protected or not) or KeePassXC passkey files",
      synopsis: "<identity> <site> --from <file> --format bitwarden|keepassxc [--password-stdin] [--dry-run]",
      flags: flagsOf(PASSKEY_IMPORT_FLAGS),
      run: wrap((c, args, io) => passkeyImport(c, args, io, input)),
    },
    export: {
      summary:
        "write a site's passkeys for a password manager: a password-protected Bitwarden export, or KeePassXC passkey files",
      synopsis: PASSKEY_EXPORT_SYNOPSIS,
      details: PASSKEY_EXPORT_DETAILS,
      flags: flagsOf(PASSKEY_EXPORT_FLAGS),
      run: wrap((c, args, io) => passkeyExport(c, args, io, input)),
    },
  };
  return group(`${c.names.subject}vault passkey`, "passkeys browser_login signs in with", subs, {
    footer: PASSKEY_FOOTER,
    prefix: `${b} vault passkey`,
    examples: [
      `${b} vault passkey add work github --url https://github.com/settings/security`,
      `${b} vault passkey list work github`,
      `${b} vault passkey rm work github --label "turno work@laptop"`,
      `${b} vault passkey import work github --from ~/Downloads/bitwarden.json --format bitwarden`,
      `${b} vault passkey export work github --all --format bitwarden --to github-passkeys.json`,
      `${b} vault passkey export work github --label "turno work@laptop" --format keepassxc --to passkeys --plaintext`,
    ],
  });
}

const PASSKEY_FOOTER = `A site in the vault can hold passkeys (ECDSA P-256 keys) next to its password, or alone.
browser_login signs in with them through Chrome's virtual authenticator, and the agent can add
one with browser_passkey_register unless the identity's policy sets passkey.register to
"person". Each passkey keeps a label (turno <identity>@<machine> by default), the machine and the
date, so you can find it on the site's security page and revoke it there.`;

const PASSKEY_EXPORT_DETAILS = `Writes the site's passkeys, private keys included, in a format a password manager imports.
Revoked passkeys are left out unless named with --label, and an existing file is never replaced.
  - bitwarden: Bitwarden's password-protected JSON export (--to is the file), one login item per
    passkey (Bitwarden signs in with the first passkey of an item only), with the site's username
    and origins, and its password with --with-password. The password of the export is asked
    twice on the terminal, or read from the first line of stdin with --password-stdin.
  - keepassxc: one KeePassXC .passkey file per passkey (--to is the folder), mode 600 (Windows
    has no file modes). The format has no encryption: it needs --plaintext, or a yes on the
    terminal.
After the export both copies sign in. Some sites watch a passkey's sign count and may flag a
clone when the two copies diverge, so to move a passkey, remove it from the vault once the
other copy works. The identity's policy with "passkey" in its disabled list refuses the export,
and so does an agent session, whatever the flags say: it runs only in your own terminal.
--dry-run makes every check of the real export and lists the files it would write.`;

const FOOTER = `The vault keeps a username, a password, optionally a TOTP secret and up to 8 extra
fields (--field <name>: a PIN, an account code; --field <name>:choice: a profile to choose) per site for one browser identity, only in the secret store (the macOS Keychain or the Linux Secret Service).
The browser_login tool fills them into the site's sign-in page without the agent seeing them,
and only on the origins given with --url. In a terminal the username is asked, and the password
and the TOTP secret with hidden prompts. From a pipe, --username-stdin reads the username from
the first line of stdin, then the password and, with --totp, the TOTP secret (base32, or the
otpauth:// URI of the QR code), one per line, then each --field in the order given (asked
hidden on a terminal, a choice asked visibly). A field is a secret by default: browser_login
fills it only into a password or tel input of the site's sign-in form, and every result hides it
anywhere; a secret needs 4 characters at least. A choice goes into a select or a text field and
is hidden where it stands as a whole word. browser_login looks for the page field whose name,
id, autocomplete or label is the field's name as a whole word, in the form of the username and
password it fills, and fills none when two match: the agent then names it by ref in fields. A
select gets the option whose value or label is the stored value.
--username <name> still works, with a warning: any user of the machine can read a command's
arguments in the process list.`;

/** The `vault` group. */
export function vaultCommand(c: Ctx): Command {
  const input = c.deps.input ?? terminalInput;
  const b = c.names.browser;
  const withModule =
    (run: (c: Ctx, args: string[], io: Io) => Promise<number> | number): Sub["run"] =>
    async (args, io) => {
      try {
        return await run(c, args, io);
      } catch (err) {
        const name = (err as Error).name;
        if (name === "VaultError" || name === "IdentityError" || name === "TotpError")
          return fail((err as Error).message);
        throw err;
      }
    };
  const subs: Record<string, Sub> = {
    add: {
      summary: "store a site's username, password, optional TOTP secret and extra fields (asked, or on stdin)",
      synopsis:
        "<identity> <site> --url <sign-in page> [--url <url>]... [--username-stdin] [--totp] [--field <name>]... [--dry-run]",

      flags: flagsOf(ADD_FLAGS),
      run: withModule((c, args, io) => add(c, args, io, input)),
    },
    list: {
      summary: "the sites in an identity's vault (never the values)",
      synopsis: "<identity> [--json]",
      flags: ["--json"],
      json: VAULT_JSON,
      run: withModule(list),
    },
    remove: {
      summary: "delete a site's credentials",
      synopsis: "<identity> <site> [--dry-run]",
      flags: ["--dry-run"],
      run: withModule(remove),
    },
    rm: { summary: "same as remove", hidden: true, run: withModule(remove) },
    passkey: {
      summary: "a site's passkeys: add (with a window), list, rm, import, export",
      synopsis: "add|list|rm|import|export <identity> <site> ...",
      ownHelp: true,
      run: (args, io) => passkeyGroup(c, withModule, input).run(args, io),
    },
    submit: {
      summary: "let browser_login submit the form (auto, default) or leave the click to the agent (confirm)",
      synopsis: "<identity> <confirm|auto> [--dry-run]",

      flags: ["--dry-run"],
      run: withModule(submit),
    },
  };
  return group(`${c.names.subject}vault`, "credentials browser_login fills without showing them", subs, {
    footer: FOOTER,
    prefix: `${b} vault`,
    examples: [
      `${b} vault add work github --url https://github.com/login --totp`,
      `printf '%s\\n%s\\n' "$USERNAME" "$PASSWORD" | ${b} vault add work mail --url https://mail.example.com --username-stdin`,
      `${b} vault add work app --url https://app.example.com/login --field pin --field profile`,
      `${b} vault list work`,
      `${b} vault list work --json`,
      `${b} vault submit work auto`,
      `${b} vault remove work github --dry-run`,
      `${b} vault passkey list work github`,
    ],
  });
}
