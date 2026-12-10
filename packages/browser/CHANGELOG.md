# turno-browser

## 0.17.0

### Minor Changes

- 6558744: `browser_batch` says it is for pages too: its description now says that a `browser_find` or `browser_evaluate` action returns its result on its line, so `[browser_navigate, browser_find]` for each page reads them all in one call. An agent that opens pages one call at a time gets that hint once per session, in the result of its third `browser_navigate` since its last batch (`turno.hint` in JSON). The benchmark suite gains a `count` task (count the Pending rows of a 120-row table).
- a5532a0: Challenge pages in Spanish and Portuguese, not only English: captchas, "verify it's you", access denied and rate limits ("demasiadas solicitudes", "muitas requisições"), and two new kinds, a locked account (logged, counted in `turno-browser reputation`, and the agent is told to stop signing in) and a session that ended (the agent is pointed to `browser_login`; not logged). The block pages of Cloudflare, Akamai, Imperva, F5 and Radware count in any language. A sign-in by hand also finds Spanish and Portuguese sign-out links (`cerrar-sesion`, `encerrar-sessao`) and `logoff`. Hidden text, link text and questions ("Account locked?") never count, and next to a password field a lock or a block counts only in an alert, so a normal sign-in page stays a normal page.
- 4a54118: One call can run at another humanize level than its identity's, with no restart: `_meta.humanize` (`off`, `light`, `full`, `adaptive` or `auto`) in a tool call's arguments holds for everything that call does, `browser_batch` and `browser_login` included, and `turno-browser do <id> <action> --humanize <level>` (and `turno browser do`) sends it. A value that is not a level fails the call.
- 57e4f0a: `turno-browser set <id> --keep-session-cookies true` (identity.json `keepSessionCookies`, format 15) keeps cookies without an expiry when Chrome closes, so a site that signs in with one still knows the identity after an idle close or after the `login` window closes. It is Chrome's own session restore, which also reopens the last session's tabs; turno closes the blank ones that would pile up. Off by default. `show` and `status` now say when a site you sign in to rests on session cookies, from a note turno keeps while the setting is off: the sign-in sites (by hand, in the vault, the health check) that had session cookies, never another site and never a cookie's name or value. With the mock keychain, whoever can read the profile folder can use a session kept this way; `keychain: "system"` ties it to the system's store.
- 5a0c1a8: `turno-browser/page`: the compact snapshot, the changes after an action (`SnapshotTracker`, `snapshotDelta`), `readPart`, `tableOfContents` and the adaptive wait after an action (`settleAfter`), for a program that drives a Playwright or patchright page in its own process, with no MCP server.
- 2a62e54: `settleAfter` (`turno-browser/page`) takes every timing of the wait after an action as an option: `graceMs`, `requestCapMs`, `navigationCapMs`, `quietCapMs` (the ceiling when the action starts no request) and `quietFrames`. It also takes `ignoreRequests`, which leaves analytics and beacon requests out, and `TELEMETRY_REQUESTS` is a starting list for it. `onReport` hears how each wait ended (`SettleReport`): its time, `settled` or `unsettled` with what was still going (requests, a navigation's load, or the DOM), and the requests it counted and left out. The MCP server adds the same report to a JSON result as `turno.wait`. A timing that is negative or not a number is an error. `SettleRequest` now includes `url()`, which Playwright and patchright requests have.
- 13e85d9: The vault keeps its values out of the process list and out of every result from a server's first call. `vault add --username-stdin` reads the username from the first line of stdin, before the password; on a terminal it is asked, as before. `--username <name>` still works for scripts but warns that any user of the machine can read it in the process list. And the MCP server now reads its identity's vault as it starts, and again after `vault add` or `vault rm`, so a page that shows a stored username before any `browser_login` (a session kept from before) shows `[vault: <site> username]` instead.
- cd4c990: A headed Chrome on a Linux machine with no display: `TURNO_BROWSER_VIRTUAL_DISPLAY=on` or `turno-browser-mcp --virtual-display` makes each server that has no display and is not `--headless` start an Xvfb of its own (free display number, no TCP listener, a private cookie), and stop it when it exits. `turno-browser doctor` reports the setting, whether Xvfb is installed, each server's Xvfb and one left behind, which `doctor --fix` stops.
- 3efe809: The changes after an action hold up on forms. An element whose own line changed (a value typed, a box checked, the focus) is that line alone, and an element whose content changed writes its children with each stretch that did not change as one `- unchanged [children=4-9]` line, going down into containers without a ref to where the change is. A status line or an error message that changes in a form's container is now a few lines instead of the container again, or the whole page.
- 0a4c683: Read mode (the Lightpanda engine) now runs `browser_read`, so an agent can read a long page's parts by ref there as it does on Chrome. It was refused before as not checked against Lightpanda.
- 7da8e01: `turno-browser-mcp --engine lightpanda --isolated` now starts. Read mode without an identity already keeps nothing between sessions (a fresh Lightpanda with no cookie jar each time), so `--isolated` asks for what it does and is accepted, instead of failing with "cannot be combined with --isolated". `--identity` with `--isolated` is still refused, and now says why.
- 0933903: `TURNO_SECRET_STORE=command:<absolute path>` names a secret helper, a program of your own (over a cloud secret manager, Vault or a password manager's CLI), that keeps every secret turno and turno-browser store instead of the Keychain, the Secret Service or DPAPI: the browser vault, the `keychain:` items of identity.json and mcp.toml, and OAuth logins. turno runs it as `get|set|remove <name>`, with values only on stdin and stdout, and never falls back to the system store when it fails. Both doctors show the helper, and fail on a value that names no usable store. `turno mcp daemon start` writes the variable into the gateway's service, and `turno doctor` warns when the installed service has another value than the shell. A helper that does not answer in 60 seconds is ended with everything it started, and one that is not executable is refused.
- e5dd4e5: `status`, `show` and `background status` (text and `--json`) now report what each running server of an identity is doing and what it costs: the engine and browser pid, when the browser launched and how long the launch took, the pages open and parked, the last navigation, and the memory of the server's process tree (PSS on Linux, RSS on macOS, not measured on Windows), split into server and browser.

### Patch Changes

- 8213f58: A click that was done is no longer reported as failed: when the page it started loading has not answered by the action timeout, the result says the click was done and not to click again (it was `ELEMENT_GONE` or `ELEMENT_NOT_STABLE`). A click on a target that never stops moving (a carousel, an animation that loops) happens once where the target is, when it is the topmost element at its center, instead of failing with `ELEMENT_NOT_STABLE`. A click on the moving target that reaches another element (the target moved between the check and the press) is cancelled and reported as `ELEMENT_NOT_STABLE` naming that element. The result says `Clicked` only when turno saw the click reach the target or the page went to the target's own link or form address (not when that address is the page's own); otherwise it says it cannot confirm the click reached it.
- 59235cf: Blocking images, fonts, media, trackers or patterns no longer turns Chrome's own HTTP cache off. Without the disk cache, Chrome blocks through its DevTools interception, which pauses only the requests a rule may block, so a warm reload loads cached files from Chrome's cache again, and a cross-site iframe or a worker is blocked too. The disk cache, or any other route in the context, still intercepts every request, and Chrome's cache stays off while one is set.
- b754e02: The compact snapshot keeps the ref of a wrapper whose control has none of its own. A styled radio or checkbox hides its native input from pointer events, so the snapshot gives the input no ref; the compact snapshot used to unwrap the nameless wrapper around it as well, which left the agent no ref to click.
- 443f9e1: The session health check finds its text or selector in any iframe of the page of the same site (`inbox.example.com` in `www.example.com`), one the page adds after it loads included; a frame of another site never counts, so an app that lives in a frame of its portal can be checked from the portal's URL. The docs now give the form of a snapshot ref: `e12` on a tab's first page, `f3e12` once the tab has gone on to another page and in an iframe; a script that picks refs out of a snapshot matches `ref=(f\d+)?e\d+`.
- 13e85d9: A vault username is hidden where it stands as a whole word, in any case, instead of inside any text: the username `admin` no longer turns "administrator" into a broken mark or blocks `browser_act`, while a username right after an escape (`?next=%2Fusers%2Fadmin`, `"hello\nadmin"`) is still hidden. When the secret store cannot be read, the server says so on stderr and every result carries a `Vault` note until a later read succeeds.
- c20b99b: The sweep of a virtual display a server left running finds it when the temporary folder's path holds a space, and `turno-browser doctor` lists only this user's Xvfb processes, running or left, not those of another user of the machine.
- 117eb7f: Read mode no longer fails every call when humanize is on. A server started with `--engine lightpanda` for an identity whose `humanize` is set, or with `--humanize` and `--engine lightpanda` together, now reads with humanize off and says so once, in its first result and on stderr: Lightpanda lays out no page, so there is nothing for human-like input to do.
- Updated dependencies [0933903]
  - turno-core@0.7.0

## 0.16.2

### Patch Changes

- Updated dependencies [5df38c1]
  - turno-core@0.6.0

## 0.16.1

### Patch Changes

- c621366: A command run by Gemini CLI (`GEMINI_CLI`) counts as an agent session, like one run by Claude Code, Codex, Copilot CLI or Cursor: turno and turno-browser ask it no question, and `vault passkey export` and `export --with-vault` refuse to run there.
- d70fcf7: The policy's check of a tool's file argument resolves a relative file name against the same folder the tool writes to, compares paths without case where the file system does, and follows a link whose target does not exist yet.
- Updated dependencies [c621366]
  - turno-core@0.5.3

## 0.16.0

### Minor Changes

- 533e6ab: Passkeys can leave the vault, by your hand only.
  
  - `vault passkey export <id> <site> (--label <label> | --all) --format bitwarden|keepassxc --to <path>` writes a site's passkeys for a password manager. `bitwarden` writes Bitwarden's password-protected JSON export, one login item per passkey (Bitwarden signs in only with an item's first passkey) with the site's username and origins, and the site's password with `--with-password`. The password is asked twice with a hidden prompt, or read from the first line of stdin with `--password-stdin`; a run with neither a terminal nor `--password-stdin` is refused. `keepassxc` writes one `.passkey` file per passkey, in the clear, so it needs `--plaintext` or a yes on the terminal. Files are written with mode 600 (Windows has no file modes) and never over an existing file, revoked passkeys are left out unless named with `--label`, a policy with `"passkey"` disabled refuses the export, `--dry-run` makes every check of the real export, and the command prints only paths and labels. No MCP tool exports a passkey, and the command refuses to run in an agent session whatever its flags say.
  - `vault passkey import --format bitwarden` reads Bitwarden's password-protected export too (`--password-stdin`, or a hidden prompt). An account-restricted export is still refused, with what to export instead.
  - `export --with-vault` puts the identity's vault in the sealed session export: each site's username, password, TOTP secret and passkeys, with the passkeys' sign counts and revoked state. It warns before the passphrase that the file and its passphrase together sign in to every site in it, and counts the sites and passkeys. It refuses to run in an agent session. `import` restores the vault into the target machine's secret store: a site already there takes the export's username, password and TOTP secret, keeps its own origins next to the export's, and keeps its own passkeys that the export does not hold (merged by credential ID); a site whose merge would hold more than 8 passkeys or 10 origins is left as it is, so an import never deletes a passkey. Before it asks, and with `--dry-run`, it lists the sites it adds and replaces, with the passkeys that stay, under the policy that will apply; afterwards it lists the sites restored, replaced and left out.
  - After either export both copies of a passkey sign in. Some sites watch the sign count and may flag a clone when the two copies diverge; the docs say to remove the vault's copy once a passkey has moved.
  - API 1.18: `vaultExportPasskeys`, `exportSession({ withVault })`, and what `importSession` restored of the vault.

## 0.15.1

### Patch Changes

- 0f0a7d0: Passkey fixes for flows, teach mode, the vault index and `vault passkey add`.
  
  - A flow with a passkey sign-in (`browser_login` with `method: "passkey"`) is saved in flow format 3. turno-browser 0.14.5 read such a flow as format 1 and replayed the step as a password sign-in; it now refuses it with "update turno-browser". Flows without one keep format 1 or 2, and this release reads all three.
  - A password sign-in, taught by typing the password or recorded from the agent's `browser_login`, is saved with `method: "password"`, and a replay signs in with the password whenever the person's own submit of the sign-in follows the step (flows taught before this release too). Under `auto`, a site that had started offering passkeys signed in with one, and the taught submit then ran on the signed-in page.
  - Teach mode folds a click into a passkey sign-in only when that click started it: a passkey dialog (not autofill) asked for by the tab's top document within 3 seconds of the click. Autofill, a request from a frame, a request the page made on its own later, and a passkey registration keep the click as a step.
  - Teach mode records no passkey sign-in, and wraps nothing on the page, when the identity's policy sets `passkey.userVerification` to `"person"`, since replay refuses the passkey method there; the click stays a step.
  - The vault index is written as version 2 only while some site holds a passkey that is not revoked, or has no password. A vault whose passkeys are all revoked, and whose sites all have a password, goes back to version 1, which turno-browser 0.14 reads; the revocations stay in the index.
  - `vault passkey add`: when the page in its window asks to sign in with a passkey, the terminal says once that the window only adds one (no passkey dialog appears there) and to sign in another way first. The window stays open. The opening line says so too.

## 0.15.0

### Minor Changes

- 6846e4c: Sign in with a passkey stored in the vault. A vault site can now hold passkeys (ECDSA P-256 keys, up to 8, in the same secret store item as its password, or alone on a site with no password), and `browser_login` takes `method` (`auto`, `passkey` or `password`) and `ref` (the page's passkey button). With `auto`, it uses a passkey when the page offers a passkey sign-in or the site has no password, and the password otherwise. The passkeys go to Chrome's virtual authenticator on the current tab for one ceremony, only on the site's origins that the policy allows and only those whose relying party covers the page, and the authenticator is removed when the ceremony settles, when the tab starts to leave the site, when it closes, after 60 seconds, or with the server. The ceremony starts from `ref`, passkey autofill, or a button named like a passkey sign-in; a passkey that is not discoverable gets the username first. Cross-origin iframes and popups on the site's origins work. The result names the passkey by its label and never carries key material (JSON: `turno.passkey` is `used`, `failed: <name>` or `left`); the new sign count is stored in the vault's index (never in the secret store item), and a passkey the site says it no longer knows is marked revoked and not offered again. A tab with the vault's authenticator is not handed to the person for its passkey prompt; every other tab is as before.
  
  Policy: `disabled` takes `passkey`, and `passkey.userVerification` is `simulated` (the default: the authenticator reports user verification with nobody there) or `person`, under which the passkey method is refused and `auto` signs in with the password. Camoufox and read mode have no virtual authenticator, and a server whose `DEBUG` turns on Playwright's protocol log refuses the passkey method, since that log would print the key. A vault index that counts passkeys is written as version 2, which turno-browser 0.14 refuses with "update turno-browser" instead of reading those sites without them; a vault with no passkeys stays version 1.
  
  Getting passkeys in: the new tool `browser_passkey_register` lets the agent add a passkey to an account it is signed in to (the page's request is narrowed to ES256, the only key Chrome can load back, and a site that does not accept it registers nothing), unless the policy sets `passkey.register` to `"person"`; `turno-browser vault passkey add <id> <site>` opens the identity in a window where the person adds one (`--force` replaces one with the same label); and `vault passkey import <id> <site> --from <file> --format bitwarden|keepassxc` reads an unencrypted Bitwarden JSON or KeePassXC passkey export once, ES256 keys only, and keeps no copy. Each passkey records its label (`turno <identity>@<machine>` by default), machine and date. `vault passkey list` shows them without key material, `vault passkey rm --label <label>|--all` deletes them, `vault list` counts each site's passkeys, and `doctor` says which sites hold some and whether the engine and policy let them be used. A recorded or taught passkey sign-in is the flow step `browser_login` with `method: "passkey"`. The API goes to 1.17 (the passkey functions, and `password` in each site of `vaultList`).

## 0.14.5

### Patch Changes

- 50b3744: Teach mode: a taught vault sign-in takes in only the fields `browser_login` fills on that page when the password is typed: the first visible user name field it recognizes (open shadow roots included) and, when the vault can fill a code, the code field, back to the last submit. Without a form, a click on a button other than a show-password toggle also ends that look back. Typing into another field named like a user name, or a vault value typed where `browser_login` fills nothing, stays a step (a vault value with no default). A sign-in starts only at the password or one-time code field `browser_login` fills (or at a password field whose text a toggle shows, when no other is in sight), and at a code only when the vault holds a TOTP secret for the site and the identity's policy does not turn TOTP off; any other code stays a step with no value, asked at each run.
  
  The person's own submit of the sign-in (a click on a submit button of its form, or Enter in it; without a form, Enter on one of its fields) stays a step after `browser_login`, marked as the sign-in's submit. A replay skips it when `browser_login` submitted the form, skips the person's Enter also when `browser_login` pressed Enter in a field of no form, and runs it otherwise, so the flow follows the vault's submit setting and the identity's policy as they are at replay. A flow with such a step is saved in flow format 2, which an older turno-browser refuses; other flows stay in format 1. `browser_login` says "Submitted the form" when the field it pressed Enter in is in a form or the page moved to another address, and otherwise that it pressed Enter in a field of no form. What the person does in the sign-in's form before submitting (a box checked, a choice, a key, a cookie banner's button) goes before `browser_login`, a show-password toggle is dropped, and a button without a form is held like a button that submits nothing: when the sign-in ends without the person's submit, the last such button goes after `browser_login` and the others before it. Escape in the sign-in's form leaves it open. When `browser_login` fails at replay and the next step is its submit, the replay says to sign in and submit by hand and to continue after that submit. `turno-browser flows` and `browser_flows` show which step is a sign-in's submit.
  
  In the page, a value of 4 characters or more typed into a password, one-time code or card field is replaced by `[sensitive field]` in the text reported of the elements the same document shows it in later (their name, label, landmark and visible text), so it is kept in no locator, fingerprint or element name, and typing it into another field keeps no default. The page checks names as the server does, word by word and also whole, and knows `tfa` and `hotp` as code words. When input comes after a taught flow holds 200 steps, or when the vault's values could not be read from the secret store as teach mode started, the side panel and `turno-browser teach` say so. A recorded `browser_navigate` address that cannot be parsed as a URL, or an `about:` address, is cut at its first `?` or `#`.
  
  The teach mode docs say that a click with another mouse button is not written down, that the panel shows no character count for a value that is never kept, and that only a step with an element can be renamed.

## 0.14.4

### Patch Changes

- df08582: Session export and import: import refuses a file whose IV is not 12 bytes or whose tag is not 16 bytes as damaged, before it derives a key, and opens the file with a 16-byte tag only, so a tag cut short no longer passes on Node 22 to 25. Any other problem while decrypting gives the one "wrong passphrase, or the file was changed" error. One `import` run derives the key once instead of twice. `export --force` writes a new file with mode 600 in place of the old one, so a replaced export no longer keeps the old file's mode, and a failed write leaves no temporary file. When the record of exports cannot be read, export keeps it as it is and says the new file is not in it (init does the same for its record of registrations). Import's help states the header check.
  
  `remove`: more of what it cannot check is listed under `left` with `"unchecked": true` instead of being passed over: a registrations record (`agents.json`) or an exports record that cannot be read or parsed (each kept, with the state folder that holds it), a half-written copy of the vault index or a recorded export that cannot be read (kept), an identities folder that cannot be listed (a secret another identity may use is then kept), a Codex config.toml that names the server in a form it does not read, and a registration recorded in a file the agent's own command does not change. Codex servers written with dotted keys or as inline tables are now found and removed, and one whose command or args cannot be read (an array over several lines) is listed as unchecked. When a process does not stop, the final check still runs. Under `--json`, and in the lines for people, the home folder is written as `~` in `command`, `reason` and `error` too. The help states the exit codes as they are (2 also for `--json` without `--yes`; 1 also for a no and an identity that does not exist) and that on Windows a turno-browser-mcp for the id other than the background server and the one that holds the identity is listed, not stopped.
  
  Flow recording: a named recording now reads the vault's values when it starts, as 0.14.3 said; the identity's own recording (`record.flows`) reads them before its first typed step is kept. A read of the secret store that fails (a locked store, a cancelled prompt) is no longer kept as "no values" until the recording ends: while it stands, no typed value keeps its default, and the store is asked again at the first step 30 seconds later, so a vault value typed by hand is known once the store answers. A machine without a secret store is not asked again. The docs and the `--record-screenshots` help now say what the code does: no screenshot is taken of a page a vault sign-in or a secret went into, until that page navigates away.

## 0.14.3

### Patch Changes

- 214161b: Teach mode and flow recording: a card number or expiry field named like one (`cardnumber`, `card_number`, `ccNum`, `card-expiry`) now counts as a card field without an `autocomplete` value, so a flow keeps no value for it. The vault's values are read from the secret store when teach mode or a recording starts and held in memory only, so a vault value typed by hand keeps no default before `browser_login` has run: a user name as the whole typed value (case aside), a password also inside other text when it has at least 4 characters. A vault value the page shows is kept in no locator, fingerprint or element name, and a trace pauses before a vault value is typed. A recorded `browser_navigate` step keeps its address without query string or fragment.
  
  A taught vault sign-in now starts only at a password or one-time code input. It takes in the user name typed into the same form on that page across a box checked or a key, and no typing before a submit, so a sign-in that asks the user name first replays as shown. Later typing is taken in only into the fields it took in. The person's own submit ends the sign-in, and is dropped only when `browser_login` will submit: with the identity's policy at `"autoSubmit": false` the submit stays a step. What the person does in the sign-in's form before submitting (a box checked, Tab, a cookie banner's button) goes before `browser_login`, while Escape, a link or a step outside the form ends the sign-in; a show-password toggle is dropped, and the button of a page that signs in from script stays a step after `browser_login`. In the page, a text area or an editable element named like a secret now reports only its length, as an input does, and names are read word by word as the server reads them.

## 0.14.2

### Patch Changes

- 400e850: Attach mode: when the agent's tab closes during a step of `browser_batch` or of another of turno's tools (`browser_replay`, `browser_act`) and Chrome moves to one of your tabs that the agent has not selected, the tool's result now says so, as a single tool call's result already did. The batch result shows it under Note, where it also passes on the note a step gives when a page closes its own tab and another tab of the agent's becomes current.
  
  With a policy's `allowedDomains` and upstream's `--allowed-origins` (or `--blocked-origins`) together, the policy's domain check now runs first: an origin that `--allowed-origins` lets through no longer skips the policy's route, or the identity's blocking and cache. Upstream's routes are set when the browser starts instead of at the first browser tool call.
  
  The engines docs now say that `show`, `status` and `doctor` read `identity.json`, so they do not reflect a server started with the `--attach` flag alone.
- 3e5de71: `turno-browser import` takes only the key derivation parameters `export` writes: scrypt `r` 8 and `p` 1, and `N` at most 2^17, so reading a `.session` file never costs more memory than writing one (about 128 MiB). A header that asks for more is refused as damaged before any key is derived. Every export written so far uses exactly these values and still imports.
- 3e5de71: `turno-browser remove` no longer reports a complete removal (exit 0) while it could not check something. What it cannot check goes under `left` with `"unchecked": true` in `--json`, as "could not check" in the plan and "not checked" afterwards, and the exit code is 1: an agent config file it cannot read or parse, a registration `init` recorded in a file Cursor's, GitHub Copilot CLI's or Gemini CLI's own command does not change (now with the step to do by hand), an identity.json or vault index it cannot read (kept, since they name the secret store items, so a later run can find them), a secret another identity's identity.json or turno's mcp.toml may use when that file cannot be read (kept), and a turno-browser-mcp started with the identity's id whose environment cannot be read (with its stop command). Agent config files are read with comments and trailing commas allowed, as Gemini CLI's settings.json allows comments, and a file that does not parse is skipped only when no quoted key in it names the identity's server. An agent file that cannot be read after the agent's `mcp remove` counts as failed, not deleted. Planning and the final check read a path with `lstat`, so a broken link is planned and checked and a path it cannot look at is not taken for gone. The final check keeps a process the plan could not tell apart when the process table cannot be read, and checks failed items again: one that is gone after all is listed as deleted. The help and the reference state the limits: vault credentials are found through the sites the vault index names, and session exports through the record kept since 0.9.0. The `--json` fields are unchanged; `unchecked` is a new field on items.

## 0.14.1

### Patch Changes

- cfd1ff4: The macOS Keychain store takes values longer than one `security` command line, such as OAuth records with large tokens, and values with a tab or a non-ASCII character. `security -i` reads at most 4095 bytes per command, so a longer value was cut short and the login or `secret set` failed; and `security find-generic-password -w` prints a value with any byte outside printable ASCII in hex, so such a value read back wrong. Those values are now stored as base64 in several items, `<name>#part:<id>:<n>`, and the item itself points at them with their count and SHA-256; reading checks the hash, and replacing or removing the item removes its parts. Values up to 64 KiB are accepted; short printable values are stored as before. The store always runs `/usr/bin/security`, the binary its items trust, instead of the first `security` on PATH. `turno mcp login` replaces, and `turno mcp logout` removes, a login whose Keychain items cannot be read back whole.
- Updated dependencies [cfd1ff4]
  - turno-core@0.5.2

## 0.14.0

### Minor Changes

- c184f5d: `turno-browser export` now carries the identity's settings (identity.json: locale, languages, region, time zone, humanize level, resources, sharing and the rest) next to its session, and `turno-browser import` restores them, keeping the importing identity's own creation date. Before anything changes, import lists each setting it changes with the old and the new value (also with `--dry-run`), and what it leaves out and why: settings that belong to the machine (`browser`, `attach`, `keychain`, an engine other than `chrome`), settings that use secret store items (`keychain:<item>` references), and a value this release does not accept. The identity keeps its own policy unless `--take-policy` is passed, and an export without one never removes it. A change to `lastClick`, `proxy`, `act`, `live`, `record`, `policy` or `sharing`, or `sidePanel` or `notify` set to `false` or `cursor` to `"off"`, is shown whole with the same warnings as `set`, and needs a yes from a person, or `--yes`, even for a new identity. Exports made by older releases still import, and say that they hold no settings.
- c59441f: `turno-browser add <id> --dry-run` on an identity that exists now says it exists and that there is nothing to create, instead of "would create". The API goes to 1.16: a host of the identity commands can offer `serve <id>` (turno-cli's `turno browser serve`), which checks that the identity exists and passes the identity's sharing on.

### Patch Changes

- c184f5d: On a terminal where only an agent's session variable (inherited by a terminal an agent opened) keeps turno from asking, the message now names that variable and the way out: a person at that terminal can run the command with `TURNO_NO_INPUT=0`. When turno asks, and when it does not, is unchanged.
- 5fd628c: In attach mode, turno changes less in your own tabs. Chrome keeps its own download settings, so a file you download goes to your download folder under its own name; the agent's downloads go there too, and the tool result that started one names the file and says that `chrome://downloads` lists it. Your tabs keep their color scheme and other media settings. In your tabs the agent has not selected, a "Choose file" dialog opens for you as usual, and their console messages stay out of the agent's console log. While turno is connected, every tab still reports that it has focus, even in the background, so a chat or mail site may treat new messages there as seen; the docs say so. When a page closes the agent's tab again after a tab of the agent's was current, the result explains it again for your tab that becomes current.
- f825ff9: In attach mode, the `devtools` tools (`browser_start_tracing`, `browser_start_video`, `browser_start_recording` and the rest of that capability) and the `network` tools (`browser_route`, `browser_route_list`, `browser_unroute`, `browser_network_state_set`) are off by default, like the `storage` tools, since they act on every tab of your Chrome. They are left out of the tool list, a call to one is refused with the reason before the browser connects, and `show`, `status` and `doctor` say why each is off. A server started with `--caps` that names `devtools` or `network` does not start in attach mode, and one that lists them because it started before attach was set refuses to connect until it starts again; `--caps storage` still lists the storage tools. A call to a tool of any capability the server leaves out is now refused the same way, instead of failing as an unknown tool.
  
  In attach mode, when the agent's own tab closes during a call and Chrome moves to one of your tabs that the agent has not selected, the result says once that the agent's tab closed, and no result shows anything of that tab (no snapshot, page section or dialog). An action whose page closed its own tab while the action ran is reported as done, not as failed, on every system. A tab of the agent's own, or one of yours it selected, is shown as before.
- c184f5d: `browser_batch` is refused before any step runs when one of its steps would be refused by the identity's policy because of its arguments (a blocked host for `browser_navigate` or a new tab, an isolated context, a file inside turno's folders). Before, the earlier steps ran first.
- c184f5d: `turno-browser doctor` on Linux without a display now suggests a virtual display (`xvfb-run -a`, or `Xvfb :99` with `DISPLAY=:99`), and when an X server of yours, such as Xvfb, is already running but `DISPLAY` is unset, it names the `DISPLAY` to set.
- c184f5d: `turno-browser export` says the passphrase rule in its first prompt ("Passphrase, 12 characters or more"), checks the length right after the first entry, and asks again when the passphrase is too short or the second entry differs (three tries in all). A passphrase on stdin is still read once, and a short one now stops the export before Chrome opens.
- Updated dependencies [c184f5d]
- Updated dependencies [c59441f]
  - turno-core@0.5.1

## 0.13.1

### Patch Changes

- 06b54ae: Attach mode (the agent working in your own Chrome) no longer closes tabs of yours. Until now a tab you opened in the 2 seconds after one of the agent's calls, or while you had paused the agent, counted as the agent's and closed with its tabs at `browser_close`, the end of the session or the idle limit. A tab is now the agent's only when its call created it (`browser_tabs` new) or when one of the agent's own tabs opened it as a popup during a call or just after; a new tab you open, a tab opened from one of yours, and anything that opens while you have the browser stay yours. `browser_tabs` close on one of your tabs is refused, by index, as the current tab or as a `browser_batch` step, with a message telling the agent to ask you to close it. The agent can still select one of your tabs and work in it, and the result of that select now says the tab is yours; it no longer works in one of your tabs it did not select, as when its own tab closed and Chrome moved to yours.
- d49e3a5: Typing into a search box that the page replaces with its own widget on the click (Wikipedia's search box, many typeaheads) works again. Since 0.13.0, `browser_type` there usually failed with `ELEMENT_GONE` after about 10 seconds; it now types into the search box that holds the focus after the click, inserted at once or key by key as before, and takes under a second on Wikipedia. The text goes to the new field only when both the old and the new field are plain search boxes, never to a field of another kind. The same applies to key-by-key typing at an explicit humanize level. When the click fails or the page is too busy to read the field in time, each key is now sent through the field itself instead of to whatever holds the focus, so text such as a password can no longer land in another field.
- 9737275: With humanize `off`, a click now lands inside its target instead of on its exact center on a busy machine too. The target's size was read with a 100 ms limit, and when the browser was slow to answer, the click quietly went back to Playwright's exact center. Now the size of a target that is already on the page is read until the browser answers, and a target not on the page yet still gets Playwright's own click, which waits for it. turno-browser's own waits before a click, double click, hover, check or select (reading the target's size, bringing it into view) now come out of the call's timeout, so the call takes no longer than its timeout; a call without one caps each of those waits at 3 seconds.
- b4b76b9: Typing into a search box that the page swaps for its own widget no longer fails now and then with `ELEMENT_GONE` when the new box comes a little after the click, as Wikipedia's search sometimes does on a slow machine. When no field holds the focus a quarter second after the click, or the page takes the clicked box away while turno-browser reads it, turno-browser now looks once more, for up to a second, with the same rules as before: the click must have gone through, and the old and the new field must both be plain search boxes. A field that never comes back still fails fast.
- c5a76c0: The description of `browser_login` that agents read now says it submits the sign-in form unless the identity turned that off, and to click the sign-in button only when the result says nothing was submitted. Until now it told the agent to click sign in itself, which cost an extra step and could submit the form twice. `SECURITY.md` and the live view docs also match what ships: submitting is the default since 0.11.0, and the step list shows a vault value as `[vault: <site> password]` (or `username`, `one-time code`) and a password you typed as `[sensitive field]`.
- f5bbb7d: The last-click rule no longer stops "Submit order" or "Place order" on a plain form where no money changes hands, such as the demo pizza form on httpbin.org. Such a button is clicked by the agent only when turno can read the whole page, open shadow roots and same-origin frames included, and finds no sign of a payment: no amount in any currency (zero included), no card fields or payment provider, no checkout or payment address, and no checkout words. A cross-origin frame, a closed shadow root, a canvas or an image could hold a price, so the click is still left to you. Amounts are also read in more forms, such as "29,99 €", "USD 10", "S/ 150.00" or "MX$1,234.56", so the banner shows the right total.

## 0.13.0

### Minor Changes

- b9dcde6: With the default humanize (`auto`), typing into a plain search box on a public site is much faster: text of up to 12 characters is typed key by key at a fast typist's pace, and longer text is inserted in one step after the pointer clicks into the field (one `input` event of type `insertText`, no key events and no `paste` event, since a real paste would go through your system clipboard), instead of seconds of key-by-key typing. It applies only to fields that say they are a search box, outside sign-in, account, payment, checkout and support pages, on sites that are not in the identity's reputation log and that it does not sign in to (vault, health check), and on pages without a password field or a sign-out control; when the log or the vault cannot be read, it stays off. A level set in `identity.json` or with `--humanize`, and `browser_type` with `slowly: true`, keep typing as before.

## 0.12.1

### Patch Changes

- 25c5b05: Chrome's highlight of the agent's target lands on the element again on a Retina screen and on a zoomed page, in the agent's window and in the live view. It was drawn at twice its place and size (or off the page) because Chrome scales the rectangle it is given by the screen's scale factor; the box is now converted with the page's layout metrics each time it is drawn.

## 0.12.0

### Minor Changes

- a41a13e: The live view shows each action on a stage: a layer of pixels over the agent's tab, drawn by the view's own WebGL2 shader, gives every kind of action its own look and color. A box converges on the element the agent clicks or types into and a ripple marks where a click lands, a band scans the page while the agent reads it, the picture dissolves as it opens a page, a trail follows a scroll or a drag, and in Full the field around the window breathes while the agent thinks. Typing is violet, reading cyan, a failure red (with its code when it has one), a click the last-click rule leaves to you amber ("Handed to you", not a failure), a step that waits for you amber (the "Now" card says what to do and has the "I am done" button, so nothing covers the page's banner), and the end of a run green. The panel has a header with the state and the identity, a "Now" card, and a timeline with an icon and a color per kind of step, the time the agent thought between calls and a line for each site it moved to. An Effects control in the header (kept in that browser) has three modes: Full (with a field of pixels around the window that is denser near the target), Balanced (the default: pixels only where the agent acts, nothing drawn between actions) and Calm (plain boxes and ripples, no pixels, where a laptop on battery starts). An effect over the page ends with its step. The effects run only while something moves and the view is visible, at most 30 frames a second; with reduced motion or without WebGL2 the view is Calm. They never say what the agent typed, only how many characters.
  
  Chrome's own highlight of the element (the default agent cursor) is blue for a click, violet while the agent types and red for a moment when the call fails, and while the agent waits for you the step's target gets an amber box, or the page an amber outline, all drawn by Chrome with nothing in the page. The person step's banner in the page is amber too, the color of a step that waits for you.
- ec49252: The agent's own Chrome window shows what it does in Chrome's side panel, next to the page: the state, a "Now" card with the step it runs and how long it has run, its steps with an icon and a color per kind, "Thought for N s" between calls and a line per site, Pause and Hand back, an amber card with "I am done" when the agent waits for you, and a button that opens the live view. It is on by default for a Chrome with a window that turno starts, with the live view on (not headless, not in attach mode, not with Lightpanda or Camoufox); `turno-browser set <id> --side-panel false` (identity.json `"sidePanel": false`, format 14) turns it off. The panel is a small extension shipped in the package and loaded at each start over the DevTools protocol (`--enable-unsafe-extension-debugging`), with the `sidePanel` permission only: no content scripts, no host permissions, no web accessible resources. It reads the live view's server on 127.0.0.1 with a code handed over the protocol to its service worker and a token of its own, never through a page. A page sees the narrower window the panel leaves (`innerWidth`, and a `resize` when it opens), as with a person's side panel; the reputation bench's probe shows no element and no main world call, and its new `extension-resources` check that no page can load a file of the extension. See [the side panel](https://turno.wimo.dev/docs/browser/live-view#the-side-panel-in-the-agents-window).
- 41a901d: Teach mode: show the agent a task once in its own Chrome window, from the side panel's "Teach a flow" or `turno-browser teach <id> --name <flow>`, and it is saved as a normal flow that `browser_replay` and `turno-browser replay` run again. Clicks, typing, choices, checkboxes, Enter, Escape and Tab, uploads, new tabs and typed addresses are written down with the recorder's rules: typed text is a parameter, a password or one-time field keeps no value, and a vault sign-in is one `browser_login` step. The panel lists the steps as they come and, on Stop, a review to rename a step, choose how each value is kept, drop steps and save. It listens from an isolated world over the DevTools protocol, so the page sees no element and no call of it. The API goes to 1.15 with `liveTeach`.

## 0.11.1

### Patch Changes

- 147625a: The help of `vault submit`, `record` and `set` now says what is on by default since 0.11.0: `browser_login` submits the form (`auto`), flows and screenshots are recorded, traces stay off, and `--disable` lists `storage`.
- 6b23ce6: The Chrome of an identity that turno-browser opens, for an agent or for `login`, no longer shows the yellow "unsupported command-line flag: --disable-blink-features=AutomationControlled" bar under the toolbar. Chrome puts that bar only on the first tab of the window it starts with, so turno-browser opens a new tab and closes that first blank one. The flag stays, so `navigator.webdriver` is still false, and the page gets back the height the bar took.

## 0.11.0

### Minor Changes

- 16ae3c1: Natural language actions (`browser_act`, `browser_extract`, `browser_observe`) are on whenever a model can answer them, without an identity.json `act` group. The server takes the first that works: MCP sampling when the connected client offers it (decided per connection), else `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` from the environment, else the Claude Code CLI (`claude -p`, `haiku`) or Codex (`codex exec`, `gpt-5.6-terra`) found on the PATH, run headless with your own login; with none of them the tools are not listed. The CLI gets the prompt on its standard input, never on its command line, runs with its tools off and no MCP server loaded, and stops after 90 seconds; `TURNO_BROWSER_ACT_CLI=off` keeps the CLIs out of it. A provider named in identity.json keeps working as before. Captcha solving is on when a solver key is configured, in identity.json or with `TURNO_BROWSER_CAPTCHA_ENDPOINT` and `TURNO_BROWSER_CAPTCHA_KEY` in the environment; without one, a result that ends on a captcha says so and hands the step to the person with `browser_request_human`. `show`, `status` and `doctor` say which path each identity resolves to and why. See [Natural language actions and captcha solving](https://turno.wimo.dev/docs/browser/natural-language-and-captchas).
- 465c6d0: Recorded flows and repeated steps check that they act on the same element. Each flow step keeps a fingerprint of its element (role, accessible name, label, nearest landmark, and the page's URL with ids as `*`); on replay, the element a locator finds must match it, or the step does not run and the replay stops with what differs and a fresh snapshot. With `record.flows` (on by default) the identity also keeps an action cache in `~/.local/share/turno/browser/action-cache/<id>.json` (mode 600): an action that names an element by a selector (a `browser_batch` step, `turno-browser do click '#save'`) is refused when the selector now finds another element than the one an earlier action worked on. Neither the cache nor a flow keeps a vault value: names the redactor knows are stored as their mark, and a locator that holds one is dropped. Measured with the new `pnpm bench:cache` on five changed versions of a form: replays went from 3 wrong-element clicks in 45 steps to none (15% of steps refused), and the same actions repeated by CSS selector from 9 wrong-element actions in 45 to none (27% refused).
- c192bd4: `browser_batch` checks each step and says why it stopped. An action can carry `expect`: text the page must show after it, text that must be gone, a part of the URL, or the value its target must hold (a field's text, the selected option's label, `"true"` for a checked box), waited for up to `timeout` ms (default 5000). The first action that fails, or whose check does not hold, stops the batch; its error starts with a stable code (the `ELEMENT_*` codes of a diagnosed element, and `INVALID_ACTION`, `TIMEOUT`, `REFUSED`, `CHECK_FAILED`, `ERROR`), its line in the batch says the code, and the result carries a snapshot of the page at the failure, so the agent needs no extra call to see where it stands.
- 6a2c0d1: Page snapshots are compact. Every element an agent can act on keeps its ref, and the text a reader needs stays, while wrappers without a name, the destination under a named link, separators, text that repeats a neighbouring button's name, refs on elements nobody acts on and runs of identical rows are left out. Measured with the new `pnpm bench:snapshot --public`: Hacker News 12,238 to 3,786 tokens, a GitHub repository page 18,879 to 7,721, Wikipedia search results 5,842 to 3,040, with every interactive ref kept and the same answers to fixed questions. A page still past about 15,000 tokens once compact (a long Wikipedia article: 128,673 tokens) comes back as a table of contents of its landmarks, headings and text fields with refs and sizes (849 tokens). The new `browser_read` tool reads one part by ref, the whole page compact, or with `full: true` the page as Playwright wrote it. `TURNO_BROWSER_SNAPSHOT=full` in the server's environment turns compaction off; `turno help environment` lists it.
- f717317: turno-browser turns its features on by default, worked out at every launch and never written into identity.json. `show`, `status` and `doctor` list each value with where it came from, for example `resources: auto (auto: the low-resource preset while memory is short)`.
  
  What changes for an existing identity, without touching its identity.json: the live view is on (it opens only with `turno-browser live`); flows and screenshots are recorded, under the 200MB cap and never of a page with a vault value (traces stay off: while tracing, Chrome loads no image or frame of another site); the `vision`, `pdf`, `devtools` and `network` tools are listed when the server has no `--caps`; `browser_login` submits the form (`vault submit <id> confirm` keeps the old behavior, and must be run again even if it was chosen before); the low-resource preset turns on under memory pressure; human-like input is `auto`; several agent sessions share the browser in their own tabs, so `browser_close` closes a session's tabs and the idle release closes the browser (`--sharing session` for one at a time; an mcp.toml block with `exclusive = true` keeps working, and doctor says how to change it); a headless Chrome gets the coherent user agent (once `login` has read that Chrome's client hints) and background throttling when the live view is off; Chrome gets the system's locale when identity.json names none; and `login` finds a health check when there is none. A key set in identity.json still wins over every default, and `off` (`--health off`, `--locale off`, `--user-agent off`) pins one off. A file with an `auto` or `false` value is written as format 14, which turno-browser 0.10 refuses.
  
  New identities created at a terminal on macOS with Google Chrome keep their cookie key in the system keychain, and `add` mentions Camoufox, Lightpanda and attach mode when they apply. turno prints the mcp.toml block of a new identity with `exclusive = false`, except in attach mode.
- c2a8cbc: The agent cursor's default (`cursor: "auto"`) is drawn by Chrome now, with nothing in the page: when the browser can be seen (a window, or the live view), Chrome highlights the element the agent acts on and shows a ripple for each click of the agent, painted above the page where no page script can see them. The highlight shows in the live view too and is hidden while the model's screenshot is taken. The named arrow, the ring and the badge drawn in the page are `cursor: "on"`, and the fallback when Chrome refuses the protocol calls. The reputation bench's probe page now reports elements no page script made under `<html>`.
- 6fbaf91: The live view is a panel now: the agent's tab next to a timeline of its steps (the time, what it did, the element or address, how long it took, and whether it failed or was not run), with the pauses, your turns and what changed when you handed the browser back. A line never shows what the agent typed, filled or selected, a script, or an address's query, and every line goes through the same redaction as the agent's results, so vault values stay hidden. When the same call on the same element fails three times in a row, the line and the status say the session looks stuck. New steps and changes of state are announced to screen readers. `turno-browser live` opens the view as an app window of your Chromium browser (`--tab` for a tab of the default browser).
  
  You can take the controls without pausing first: clicking, typing or scrolling on the picture while the agent works, or in the agent's Chrome window, makes the agent's next call wait. The browser goes back to the agent 5 seconds after your last input, or with the view's Hand back button (Resume before), and the waiting call is told that you used the browser and what changed. `turno browser live` without a running server no longer says the view is off when only no server runs.
- 3a1482a: The last click is yours: when the agent's `browser_click` would place an order, make a payment, send a message or money, publish a post or confirm a deletion, turno-browser does not click. The agent is told what the click would do and to ask you with `browser_request_human` and `requireHumanClick`, and that step's banner says what the click does, from the page: the order's total, the amount, who a message goes to. The check is conservative: a word that also names a harmless step ("Buy now", "Send", "Post", "Delete") counts only when the page agrees (a checkout with an amount, a message being written, a dialog that warns it cannot be undone), and steps on the way ("Add to cart", "Proceed to checkout", "Send code") never count. `turno-browser set <id> --last-click false` turns it off.
  
  turno-browser shows a notification of the system when the agent waits for you (a person step, a passkey prompt, a captcha no solver answers) and when it is done after a long run, with `osascript` on macOS, `notify-send` on Linux and a PowerShell toast on Windows. The text is redacted like any result and is never run as a script. `turno-browser set <id> --notify false` or `TURNO_BROWSER_NOTIFY=off` turns them off. identity.json format 14 also takes the `notify` and `lastClick` keys; a file that sets one is refused by an older turno-browser.
- 612479e: The `storage` tools (cookies, localStorage, sessionStorage and the storage state file) are listed by default, with session values masked: a cookie that is HttpOnly, named like a credential (`session`, `sid`, `token`, `auth`, `csrf`, `login`) or holding a random-looking value, and the tokens in stored items, read `[masked]`. Names, domains, paths, expiry and flags stay. After every browser call the server reads the cookies and the page's web storage, so a random-looking session value is also hidden from `browser_evaluate` (`document.cookie`), response bodies, console messages, snapshots and written files. A mask written back keeps the value it stands for, in the same cookie or item only, so `browser_cookie_set` with `[masked]` and `browser_set_storage_state` with a saved file keep the session. Attach mode and a policy that lists `storage` keep the tools off.
  
  Without a proxy of its own, an identity's Chrome follows the system's proxy as before; `show` and `status` now name it (macOS `scutil --proxy`, Windows Internet Settings, GNOME settings or the proxy variables), and `"proxy": false` makes Chrome connect directly. With a proxy in use, turno-browser looks up where it exits (one HTTPS request to get.geojs.io through the proxy, once a day per proxy) and warns when the identity's time zone or locale does not match; `TURNO_BROWSER_EXIT_CHECK=0` turns the lookup off.
- a6e1eef: What a page reads about the browser is now what the same Chrome shows without turno on this computer. The color scheme, reduced motion and contrast follow the system instead of Playwright's light default. A headless Chrome reports the computer's primary display and the window Chrome would open on it (1200x852 on a 1512x982 MacBook screen) instead of a 1280x720 page on an 800x600 screen; a viewport, device or `--window-size` you set still wins. An identity's time zone and locale are set when Chrome starts (`TZ` and `LANG` of its process, `--lang`, `--accept-lang`), so workers read the same values as their page, and without a locale in identity.json Chrome reads the system's language itself, as it does for a person (on macOS that is `es-419` for a Mexican Spanish system, not `es-MX`).
  
  The passkey watch no longer adds a script and a binding to every page: it wraps `navigator.credentials` only on a sign-in page while the agent acts on it, and puts Chrome's own methods back 3 seconds later, so a page reads native methods at load. With human-like input off, a click lands at a point inside its element instead of the exact center, at no cost in time. An identity that names no browser runs Google Chrome from ~/Applications too.
- cbed7d4: An action that stays on the page (a click, a key, a selection, a drag) answers with what changed since the last snapshot the agent was given, by ref, when it is the same session and URL and the changes are under half the compact page. Before, the result only linked the snapshot file Playwright wrote, and an agent that wanted to see what its click did called `browser_snapshot` for the whole page: opening the "Code" menu on a GitHub repository page now answers with 262 tokens of changes, against 7,683 for the page. A navigation, another tab or a change that is most of the page answer as before, and `browser_snapshot` always returns the whole page. `TURNO_BROWSER_SNAPSHOT=compact` turns the changes off.

### Patch Changes

- 2187b40: `turno-browser doctor` says whether the installed patchright-core is the version the reputation suite last passed with, and warns when it is another one: how turno's scripts reach pages and the automation leak checks were not verified on it.
- e2e3b8c: The wait after a click, key press or typed text now ends as soon as the page is done with the action: the requests it started have answered (or none started within 100 ms), a navigation has reached DOMContentLoaded, and nothing on the page changed for two animation frames, checked in an isolated world the page cannot see. Playwright's fixed wait (`settle`, 500 ms by default, twice when the action made requests) is now only the limit. On the local evaluation suite a click went from 860 ms to 413 ms at the median (1,432 to 552 ms at p95), with the agent cursor's glide in both. Camoufox and read mode keep Playwright's wait.
  
  Action errors that name what is in the way start with a stable code (`ELEMENT_COVERED`, `ELEMENT_HIDDEN`, `ELEMENT_DISABLED`, `ELEMENT_READONLY`, `ELEMENT_GONE`, `ELEMENT_NOT_STABLE`), which JSON results carry as `code` with the covering element as `cover`. A click that opens a `confirm()` or `alert()` dialog no longer hangs until the client's timeout, and `browser_handle_dialog` answers it while the agent cursor draws (it waited on the page the dialog holds) and without a step screenshot waiting out its 5 seconds. A page that closes its own tab right after an action returns the tab now current instead of an error.

## 0.10.1

### Patch Changes

- 2c8541c: A tool call whose navigation the policy takes back no longer waits until a timeout. The tab used to go back in history, and Chrome restored the page from its back/forward cache, for which Playwright sees no DOMContentLoaded or load: a `browser_navigate` whose redirect left the allowed domains could wait the full 60 s navigation timeout, which is also the MCP client's limit, so the call failed with "Request timed out", and a click on a refused link took about 15 s. The tab now loads its last allowed page again, and the call returns as soon as it shows.

## 0.10.0

### Minor Changes

- d65d855: turno-browser runs on Windows 10 and 11 (x64): `npm install --global turno-browser`, no admin rights. It finds Google Chrome, Microsoft Edge and Brave in `Program Files`, `Program Files (x86)` and `%LOCALAPPDATA%`, and `install-browser` puts Chrome for Testing in `%LOCALAPPDATA%\ms-playwright`. Identities live in `%LOCALAPPDATA%\turno\data`, settings in `%APPDATA%\turno` and runtime state in `%LOCALAPPDATA%\turno\state`; the `TURNO_*_DIR` and `XDG_*` variables still move them. The background server and the live view listen on named pipes (`\\.\pipe\turno-browser-<id>-<hash>`) instead of socket files. A Chrome left running is found through its profile's lock and the process table, and ended with its helpers by `taskkill /T`; messages say `taskkill /PID <pid> /T /F` where they said `kill <pid>`. `setup` and `init` register the server as `cmd /c turno-browser-mcp --identity <id>`, and `init --yes` runs an agent's `.cmd` command through `cmd.exe` with each argument quoted. The vault and `keychain:` secrets use turno-core's Windows secret store (DPAPI files). Lightpanda has no Windows build.
  
  turno-core: the turno folders follow Windows' conventions (`%APPDATA%`, `%LOCALAPPDATA%`), `findOnPath` reads `PATHEXT`, a file replaced while another process reads it is retried instead of failing, and `killTree` ends a process tree on every platform. The Windows process table and the DPAPI store call WMI and DPAPI through .NET only, with no cmdlet, so Windows PowerShell answers in a fraction of a second even in the few variables an agent passes its servers (a cmdlet there took 20 seconds).

### Patch Changes

- 30e4617: turno-browser now also comes as a standalone executable for machines without Node or npm: one file per platform (macOS on Apple silicon and Intel, Linux x64, and an experimental Windows x64) on each GitHub release, with `SHA256SUMS` and build provenance attestations. The executable is both programs: `turno-browser <command>`, and `turno-browser mcp` for the MCP server. In it, `turno-browser setup` and `init` give the agent the executable itself (`<path>/turno-browser mcp --identity <id>`), and `status` and `doctor` recognize that entry in an agent's config. See [Install without Node](https://turno.wimo.dev/docs/browser/get-started#install-without-node).
- c80b30c: A secret store on Windows: each item (a vault credential or a `keychain:` secret) is a file in `%LOCALAPPDATA%\turno\secrets` encrypted with DPAPI for the current user, through Windows PowerShell 5.1 with the value on stdin, never in a command line. It needs no admin rights and no native module, has no size limit (Credential Manager caps an item at 2560 bytes), and checking whether an item exists only looks at the file. `turno-browser doctor` now names the secret store in use, and on Windows its folder.
- Updated dependencies [d65d855]
- Updated dependencies [c80b30c]
  - turno-core@0.5.0

## 0.9.0

### Minor Changes

- acb9cf6: New per-identity policy in identity.json (format 13), written only by the command line: `turno-browser set <id> --policy-file <file>` (or `--allowed-domains`, `--disable`, `--auto-submit false`, `--no-policy`), `add` with the same flags, and `init --policy-file <file>` for an onboarding without a terminal. `allowedDomains` (like `example.com`, `*.example.com`, `localhost:*`) checks every main-frame navigation of every tab: `browser_navigate`, `browser_tabs` new, links, forms, scripts and popups are stopped before they leave Chrome, and a redirect to another host is taken back when it commits; the call fails with an error that names the host and the allowed list. Scripts, images and data a page loads from other hosts are not checked. `disabled` removes features from the identity (`act`, `captcha`, `login`, `totp`, `attach`, `evaluate`, `run_code`, `network`): their tools are not listed and are refused, and the settings they need are refused. Any policy turns `browser_run_code_unsafe` off, `allowedDomains` turns the network routing tools off, a tool's file argument inside turno's own folders is refused, and the server refuses to start with a `--caps` whose tools the policy turns off. `autoSubmit: false` keeps `browser_login` from submitting whatever `vault submit` says. `show --json` and `status --json` show the policy. An older turno-browser refuses an identity.json with a policy.
- 4088401: `turno-browser init` runs without a terminal. With `--yes` it now runs the agent's own `mcp add` command (for example `claude mcp add --scope user browser-<id> ...`) with its output captured, instead of only printing it; without `--yes` it still prints it. An agent that already has the identity's server is left as it is, so running `init` twice adds nothing and does not fail. `--json` prints one report of what was created, the sign-in step, and the agent's registration (the command it ran, its exit code and output), and never asks. `init` exits 1 when the agent's command fails and 127 when `--yes` names an agent whose program is not on the PATH. Each registration is recorded in the identity's state folder, so `remove` can take it out again.
- aa6bfe2: What a person sees in the browser comes in Spanish when the identity's locale is Spanish (`es`, `es-MX`, `es-419`; else the first of `languages`): the live view page and its messages, the `browser_request_human` banner and its Done button, the agent cursor's badge and the welcome page of `turno-browser login`. Any other locale, or none, keeps English. Tool results, tool descriptions and CLI output stay in English. The live view now shows a person step's pause as "Paused (your turn)" instead of the tool name.
- 6bf9b12: A low-resource preset for machines short of memory: `turno-browser set <id> --resources low` (identity.json `"resources": "low"`, or `turno-browser-mcp --resources low`) keeps at most 2 tabs open, parks an unused tab after 2 minutes, closes Chrome after 5 minutes without a tool call and the background server after 5 minutes without a request, turns off Chrome's back/forward cache so a parked tab frees its memory at once, and adds a short note to tool results while the system reports memory pressure. A key set on its own (`--tabs-max`, `TURNO_BROWSER_IDLE`, `--background-idle`) still wins over the preset. `turno-browser doctor` shows the memory pressure. The memory pressure probe mcpd uses moved to `turno-core/memory`, so turno-browser reads the same level.
- fb4c2e3: An identity can run on another Chromium-based browser than Google Chrome: `turno-browser set <id> --browser chrome|edge|brave|chromium|chrome-for-testing|<path>` (also on `add`; identity.json `browser`, format 13). Every command uses it: the agent's server, `login`, `export` and `import`, the background server and `replay`. A server's own `--browser` or `--executable-path` still wins over it. When Google Chrome is not installed, `add` and `init` pick the first browser they find and write it to identity.json, so a profile never changes browser by itself. Switching the browser of a profile another browser already opened is refused unless you pass `--force`, since the new browser rewrites the profile and, with `keychain: "system"`, cannot read the old one's cookies.
  
  New `turno-browser install-browser`: for a machine without any Chromium-based browser and no admin password, it downloads Chrome for Testing into the user cache with the installer of the patchright-core turno-browser uses (about 190 MB, no system change). `doctor` lists every browser it finds (Chrome, Edge, Brave, Chromium, Chrome for Testing), starts the first one when Chrome is missing, says which browser each identity uses and whether it is installed, warns when a newer browser last opened a profile, and names `install-browser` when there is none. turno-cli needs turno-browser's API 1.14.
- 0d9363d: A page's passkey prompt hands the browser to the person by itself. When a page starts a WebAuthn ceremony that puts up Chrome's passkey window (creating a passkey, or signing in with one), the agent's calls wait while a banner (in the identity's language, English or Spanish) asks the person to use their passkey there, and the step ends when the request settles, when the page navigates away from it, on Done or after 5 minutes. The call that started it (or the next one) says how it went, even when the identity's policy stopped a navigation during it: created, used, cancelled or timed out, left, or failed with the error's name, never credential data (`turno.passkey` in JSON). Passkey autofill (`mediation: "conditional"`) never stops the agent. Passkeys need a visible Chrome window: the watch, a small script that wraps `navigator.credentials`, goes in only when someone can see the browser (a Chrome window, or the live view on), like the agent cursor's `auto`. With `--headless` and the live view on, the live view cannot show Chrome's passkey window, so the agent is told to ask the person for a browser with a window instead of waiting. In attach mode only the agent's own tabs count.
- 4088401: Behavior change: `turno-browser remove <id>` (and `turno browser remove`, `turno identity remove browser:<id>`) now asks before it deletes anything, showing the list of what goes. `--yes` skips the question; without a terminal and without `--yes` it refuses with exit code 2 instead of deleting. It also removes what it used to leave behind: it stops the identity's background server, a Chrome on its profile and the turno-browser-mcp processes started for it (instead of refusing while they run); it takes the identity's MCP server out of each agent that has it with the agent's own command (`claude mcp remove --scope user browser-<id>`, `codex mcp remove`, `copilot mcp remove`, `gemini mcp remove`); it deletes the `keychain:` items identity.json references (proxy, act, captcha) unless another identity or turno's mcp.toml uses them, the vault's credentials even when the vault index is broken, and the session exports it wrote. Chrome's own cookie key (`"keychain": "system"`) is shared with every Chrome profile and is kept. Afterwards it checks that nothing is left and exits 1 when something is. `--json` reports `planned`, `deleted`, `failed`, `left` (each with the step that removes it) and `kept`. `destroy` is another name for `remove`. `turno identity remove browser:<id>` passes `--yes` and `--json` on to turno-browser.
- 4088401: New `turno-browser status [<id>] [--json]` (also `turno browser status`): each identity at a glance, read only. It shows the profile, a summary of identity.json (time zone, languages, engine, sharing, humanize, live view, recording, act, captcha, proxy), who holds it, the vault's sites and submit policy, the last sign-in by hand, the host names the profile holds cookies for (never their names or values; not read while Chrome has the profile open, and noted where Node has no `node:sqlite`), when it last served a tool call, and the agents whose config has it. A server now records the time of its last tool call (at most once a minute) in the identity's state folder, `last-used.json`. `doctor` checks that the secret store has an item for each vault credential (a lookup, never the value), and, run as turno-browser, which agents' configs have each identity: a server whose command is gone, one whose identity was deleted, a registration init made that the agent lost, and a config file that cannot be read. Only entries that run turno-browser-mcp count as turno's, so a server merely named `browser-<something>` is left alone by doctor and by `remove`.
- 31dc9de: A person step no longer outlasts the agent's tool call. A `browser_request_human` call waits for the step at most `waitMs` (50 s by default, up to 4 minutes); if the person has not finished by then, the call returns a "still open" result with the step's id and the step goes on, with the banner up and every other call held. The agent calls `browser_request_human` with `{ "continue": true }` (or the step's id) to keep waiting, and the step's timeout still counts from when it began. A call with a new instruction while a step is open is refused and names the open step. The click that starts a page's passkey prompt waits in the same pieces, and a cancelled call ends the step it asked for.

### Patch Changes

- f42408b: Attach mode no longer fails with "DevToolsActivePort is not a port and a path" when it reads the file while Chrome is still writing it, for example right after Chrome starts with remote debugging on. It now reads the file again for up to 5 seconds while it is missing, empty or partial, and only then says what to do. `turno-browser doctor` still checks it once, without waiting.
- Updated dependencies [6bf9b12]
  - turno-core@0.4.0

## 0.8.0

### Minor Changes

- b94a272: New tool `browser_request_human`: the agent hands the browser to the person for a step only they may do (a password, a captcha, an emailed code, a second factor, accepting terms). The tab comes to the front with a banner that shows the instruction and a Done button, and a ring around the target; every call of every session waits until the step ends on a URL, a selector, Done or the timeout (5 minutes by default, 10 at most). The result says what changed and how many clicks and fields the person made, never what they typed. It works with a Chrome window, or with the live view open on a headless Chrome.

### Patch Changes

- 298c744: The agent cursor follows the pointer path with humanize on, counts the other busy sessions on the badge with shared tabs, keeps the typing bubble up long enough to see, and keeps its label inside the page. Each session's cursor is named after its own agent ("Claude Code", "Codex", "Cursor", "Copilot", "Gemini CLI") instead of the raw client name or the name of the first one: mcpd sends the client's name with each call (`io.turno/client` in `_meta`), and a shared host uses each connection's own.
- ce785fd: A password or one-time code never reaches the agent, whoever typed it: every page snapshot (also the snapshot files an action writes to the workspace) shows its value as `[sensitive field]`, and the value is hidden from every later result. `browser_type`, `browser_fill_form` and key presses into a password or one-time code field are refused with an error that says to ask the person (`browser_request_human`) or to use `browser_login`; a flow replay types one only from the secret store (`keychain:<item>`) or from the hidden prompt of `turno browser replay`, which names those parameters for the server it starts in `TURNO_BROWSER_PROMPTED_PARAMS` (listed in `turno help environment`). `browser_network_requests` and `browser_network_request` keep the names of credentials and show `[redacted]` for their values (Authorization, Cookie and Set-Cookie headers, token, code, session, key, secret and password fields), also in a file saved with `filename`. A tool result that ends on a captcha, "verify it's you" or block page says so and suggests that the person handles it.
- 3a8e4b3: `turno-browser set --help` describes `--engine camoufox` by what it needs and what it lacks, without a "not recommended" label, like the other opt-in settings.
- 70e2adc: `turno-browser init --agent json` ends with "start a new session of your MCP client" instead of "start a new any MCP client session".

## 0.7.0

### Minor Changes

- 69f67a1: The agent cursor: when someone can see the browser (a Chrome window, or the live view), each page shows that an agent is at work and where. A Figma-like arrow with the agent's name and the identity glides to each element it acts on, a ring marks the element, a click leaves a ripple, a field being typed into gets a typing bubble, and a thin frame with a badge ("turno · Claude Code at work", or "paused · you have the controls" while the live view's pause is on) goes around the page while calls run. Several agent sessions on one identity's Chrome each get a cursor and a color of their own, and with humanize on the arrow follows the real pointer path.
  
  It is drawn in a closed shadow root that is out of the accessibility tree, out of the page's text and never a click target, and it is hidden while the model's screenshot is taken, so the model sees the page as before. `turno-browser set <id> --cursor auto|on|off` (identity.json `cursor`, format 12) and `turno-browser-mcp --cursor` choose it: `auto` (the default) draws it when the browser can be seen, and `off` leaves pages exactly as they are.
- 0c723fc: `turno-browser init` sets turno-browser up step by step: it names and creates an identity (or
  uses one that is there), opens Chrome to sign in by hand on a first site, finds the agents
  installed here and runs the agent's `mcp add` command only on a yes. Without a terminal it needs
  `--identity` and `--agent`, skips the sign-in and prints the command instead. `turno-browser`
  with no command now points to it.
  
  The first steps say more of what happened:
  
  - `login` opens a page that says what to do instead of a blank tab, and on close names the sites
    that were opened, or says that nothing new was signed in.
  - `show` has a "last sign-in" line, local times and a hint to turn on the health check;
    `doctor` says when an identity was never signed in by hand.
  - `list`, `show` and `doctor` say "not in use" instead of "free".
  - `do <id> end` says that Chrome stays open in the background server and how to close it now.
  - `do` errors no longer start with "Error: Error:", and a stale ref or text where a ref goes gets
    a hint (`snapshot`, `find`).
  - `setup claude` suggests `claude-code`.
  - `add` prints its next steps with each explanation on its own line, so the commands paste into
    zsh as they are.

## 0.6.0

### Minor Changes

- cd53ee9: `turno-browser completion <zsh|bash|fish>` prints a shell completion script: commands, identity
  names, setup agents, `do` actions and each command's flags. It only reads identity folders, so
  completing never starts Chrome or reads the secret store. The scripts come from turno-core, which
  turno uses too.

### Patch Changes

- cd53ee9: - `turno --help | head` and `turno-browser --help | head` end quietly instead of printing an
    EPIPE stack trace when the reader stops early.
  - Bash completion works on the bash 3.2 macOS ships: each word reaches turno on its own, and
    the script loads with `eval "$(turno completion bash)"`, since bash 3.2 cannot source `<(...)`.
  - `turno mcp daemon run` stops by itself when its home folder is removed (a throwaway HOME
    someone deleted), instead of running on with nothing left to serve.
- Updated dependencies [cd53ee9]
- Updated dependencies [cd53ee9]
  - turno-core@0.3.0

## 0.5.0

### Minor Changes

- 44fb809: `turno-browser-mcp --identity <id> --background` serves an identity to the shell without turno: MCP over streamable HTTP on a Unix socket in a private folder of the identity's state (or 127.0.0.1 with a per-server token where a socket cannot be used), one Chrome shared by every connection with the identity's sharing rules, and an exit after 15 minutes without a request (`--background-idle`, `TURNO_BROWSER_BACKGROUND_IDLE`). While it runs it alone drives the identity's browser: a stdio server of the same identity refuses calls that need the browser with a message that names it, and it does not start while another process has the identity's Chrome open. The package exports a client for it (`startBackground`, `backgroundStatus`, `openBackgroundSession`, `stopBackground`), also in the typed api, now version 1.11. turno-cli now asks for turno-browser 1.11 or a later 1.x.
- df52afc: turno-browser has its own `turno-browser` command: add, list, show, set, login, vault, export, import, flows, replay, record, traces, live, pause, resume, doctor and reputation work without turno, with `--version` and a help grouped by section. `turno-browser add` prints how to connect an agent instead of an `mcp.toml` block, and `turno-browser do` says it needs turno for now. `turno browser ...` and the browser part of `turno identity ...` now run turno-browser's commands through its typed api (API_VERSION 1.12, new member `cli`) with the same flags, output and exit codes, so turno-cli needs turno-browser 1.12 or a later 1.x. turno-core gains `turno-core/cli`, the command line toolkit (arguments, output, styles, exit codes, command groups, hints, hidden input) that both programs share.
- e2b1779: `turno-browser do` works without turno: it starts the identity's background server on the first action, keeps one session per agent or shell between commands, and ends it with `end`, `close` or when that process exits. `turno browser do` keeps going through mcpd.
  
  New `turno-browser` commands: `setup <claude-code|codex|cursor|copilot|gemini|json> [--identity <id>]` prints the MCP config that gives an agent an identity (it writes nothing; `--json` for scripts), `background status|start|stop` shows and controls the background servers, and `secret set|has|list|remove` stores the `keychain:<item>` secrets identity.json names, in the same store and items as `turno secret`.
  
  Hints, errors and doctor fixes name the commands of the program you typed: `turno-browser ...` on its own (the MCP server's messages too), `turno browser ...` and `turno identity ... browser:<id>` inside turno. `turno-browser doctor` lists a running background server, and a stdio server refused by a background server names `turno-browser background stop <id>`.
  
  turno-core exports the owner, name and lock of a shell session of browser commands (`turno-core/cli`), shared by `turno browser do` and `turno-browser do`.
  
  The npm description, keywords and MCP Registry entry follow the new tagline. Wording: the help no longer labels the off-by-default settings (natural language actions, captcha solving, network and user agent, Camoufox) as "not recommended"; they stay off by default and the help still says what each one sends where.

### Patch Changes

- d97dbec: Human-like input no longer falls back to a plain fill or click on a busy machine: the steps before
  an action (reading the field, aiming at the element) now wait up to 3 seconds for it instead of 1.
- Updated dependencies [df52afc]
- Updated dependencies [e2b1779]
  - turno-core@0.2.0

## 0.4.0

### Minor Changes

- 50facc9: Record and replay. `browser_record` saves an agent's actions on an identity as a named flow, each
  element kept four ways (Playwright's locator, role and name, text, CSS path) and typed text as
  parameters; passwords, one-time codes and values marked sensitive are never saved, and a vault
  sign-in is kept as `browser_login` with the site name. `browser_replay` runs a flow with
  parameters (`keychain:<item>` reads one from the secret store) and, when a step no longer fits,
  stops with a report the agent can continue from; `browser_flows` lists them. Opt-in per identity
  (`record` in identity.json, `turno browser record <id>`): every session as a flow, Playwright
  traces and a screenshot per action under a size cap, with the trace stopped around sign-ins.
  New commands `turno browser flows|replay|record|traces`; `traces --open` uses the trace viewer
  bundled with patchright-core.
  With `"sharing": "tabs"` a recording holds only the session that started it and replay runs in
  that session's tabs; traces and screenshots are refused in attach mode and in read mode.
- e94a153: Natural language actions and captcha solving for browser identities, both not recommended and off by default.
  
  - `turno identity set browser:<id> --act` lists `browser_act` (an instruction carried out one stock browser action at a time, every step shown), `browser_extract` (data off the page as JSON) and `browser_observe` (proposed calls, not run). The model is your client's, through MCP sampling, or a chat completions API you name with `--act-provider chat-completions --act-endpoint <url> --act-model <name> --act-key keychain:<item>`. The model sees the instruction and a snapshot of the current tab with vault values and password, one-time code and card fields hidden; it can only click, type, select, press keys, hover, drag, wait and go back on that tab; steps, tokens and time are capped per call (`--act-max-steps`, `--act-max-tokens`, `--act-timeout`). A recorded flow keeps the stock steps it chose, never the instruction or the page.
  - `--captcha-provider task-api --captcha-endpoint <url> --captcha-key keychain:<item>` lists `browser_solve_captcha`, which sends a reCAPTCHA v2, hCaptcha or Turnstile widget and the page address to that solver service and puts the token into the page. The service sees the page, and solving a site's captchas by machine may break its terms: it is meant for your own accounts. Every attempt is a line in the identity's reputation log, and `turno browser reputation` shows a `solved` column once a solver answered. Read mode refuses it.
  - Keys are only `keychain:` references read from the secret store at use time, refused as literal values without being echoed, and hidden from every result.
  - identity.json format 8 (`act`, `captcha`); turno-browser API 1.7, which turno-cli now requires.
- dcc2b97: Two opt-in engines for browser identities and servers, both off by default.
  
  Read mode runs an identity (or one server) on Lightpanda instead of Chrome, for reading pages
  with a fraction of the memory: `turno browser set <id> --engine lightpanda`, or
  `turno-browser-mcp --engine lightpanda`. turno never downloads Lightpanda; it runs the
  `lightpanda` on your PATH (or at `TURNO_LIGHTPANDA_PATH`), on a private Unix socket with
  Lightpanda's telemetry off. The tools that work there run; the others (screenshots, dialogs,
  drag and drop, uploads, `browser_login`) are refused with the reason before they reach the
  browser. An identity in read mode keeps its own cookie jar, apart from its Chrome profile.
  
  Attach mode connects to the Chrome you already have open, so the agent works in your signed-in
  browser: `turno browser set <id> --attach auto` (after you turn on remote debugging at
  chrome://inspect/#remote-debugging, Chrome 144 or newer), a Chrome user data folder, or a
  loopback endpoint; `turno-browser-mcp --attach <target>` for one server. Chrome asks you to allow
  each connection. turno works in a tab of its own, closes only the tabs it opened (on
  `browser_close`, at the end of the session and at the idle limit) and never closes Chrome; the
  tab governor leaves your tabs alone, and `browser_run_code_unsafe` is refused.
  
  `turno browser doctor` gains an Engines section (Lightpanda found or how to install it, a
  Lightpanda left running, which `--fix` stops) and checks each identity's attach target without
  connecting. identity.json is now format 6 (`engine`, `attach`), and the turno-browser API is 1.5.
  
  Read mode works with `"sharing": "tabs"`. Two pairs are refused with the reason, in identity.json
  and from server flags: attach mode with `"sharing": "tabs"` (turno keeps one agent's tabs apart
  from yours in your Chrome, not several sessions apart), and read mode with `humanize` (Lightpanda
  lays out no page, so there is no pointer path to play). Attach mode works with `humanize`.
- 4814fb8: Human-like input for browser identities, off by default. `turno identity set browser:<id> --humanize light|full|adaptive` (or `turno-browser-mcp --humanize <level>`, which wins) makes the stock click, hover, type, fill form, select, drag, press key and coordinate tools, and `browser_batch`, move the pointer along a curve from where it last was to a point inside the target, hold the button for tens of milliseconds and type short text key by key with per-key delays. `full` adds a move time that follows distance and target size, overshoot and correction, a reading pause on a new page, longer gaps between words and wheel scrolling; `adaptive` is `light`, and `full` on a site where the identity met a challenge page. Tool names, arguments and results do not change. The setting is the `humanize` key of identity.json (format 4, with an optional `seed`), and turno-cli needs turno-browser API 1.3 for it.
- 6698608: Live view and take-over for browser identities, off by default. `turno browser set <id> --live true` (or `turno-browser-mcp --live`) serves a view of the agent's tab on 127.0.0.1 with a per-server token; `turno browser live <id>` opens it through a link that works once and is never printed. `turno browser pause <id>` (or Pause in the view) holds the agent's next call, up to `live.wait` (2 minutes by default), while you act in the window or through the view; `turno browser resume <id>` lets it go, and each held call is told what changed (URL, title, tabs, your input) and a call that would act on stale refs is not run: it returns an error with a fresh snapshot. The natural language and captcha tools are held too, and a `browser_act` run stops at its next step. A page that holds a vault value or a password is never shown, including a sign-in typed key by key with humanize. Read mode and attach mode refuse the view and keep pause and resume. turno-browser API 1.9, identity.json format 10.
- c716051: Opt-in network and user agent settings, and a Camoufox engine, all off by default and not
  recommended for your own accounts. identity.json format 11 adds `userAgent` and `proxy`, and the
  `engine` key takes `"camoufox"` (also format 11); API_VERSION is 1.10 and turno-cli needs it.
  `"userAgent": "coherent"` takes no typed value: a headless Chrome gets the user agent a headed one
  of the same version sends, with its real client hints metadata, and a launch check refuses any
  contradiction between the user agent, client hints, platform, headers, languages and time zone.
  `proxy` sends the identity's traffic (sign-ins included) through an http, https or SOCKS proxy,
  with its password only from the secret store, hidden from every tool result, and WebRTC limited
  to the proxy. `--engine camoufox` runs an identity on an installed Camoufox through stock
  playwright-core, with its own Firefox profile; turno never downloads it, and every stock tool but
  `browser_run_code_unsafe` runs, as do natural language actions, `browser_login` and
  `turno browser do`. Captcha solving is refused with it, and the live view shows no picture there
  (pause and resume work). The act model's prompt and the live view's tab list hide the proxy
  credentials. New flags on `turno identity set` (`--user-agent`,
  `--proxy-server`, `--proxy-username`, `--proxy-password`, `--no-proxy`), doctor checks for
  Camoufox and the proxy credentials, and fingerprint bench checks that compare headers and a
  worker with the page.
- 4b9556f: Several agent sessions can now share one browser identity, each in its own tabs. Turn it on per identity with `"sharing": "tabs"` in identity.json (`turno identity set browser:<id> --sharing tabs`, or the server's `--sharing tabs`) and serve the identity with `exclusive = false` in mcp.toml; the default stays one session at a time. Each session gets its own current tab and holds the tabs it works on: another session's call on one of them waits up to 10 seconds and then fails with a message that names the holder. A session lets go of its tabs when it ends (mcpd now tells servers that declare the `io.turno/sessions` capability), when a tab closes, or after 5 minutes without a call. `browser_close` closes only the calling session's tabs, tab lists mark the tabs other sessions hold, and the tab governor's cap counts each session's tabs apart. `turno identity add browser:<id> --sharing tabs` prints the matching mcp.toml block. turno-browser's API version is now 1.4.
- 3bd7bc2: Follow-ups for browser identities.
  
  A tool call no longer starts while the tab governor is still closing a popup or a parked tab, so
  the call cannot fail with "Target page, context or browser has been closed". A Chrome that does
  not stop after SIGKILL gets 5 seconds instead of 2 before turno calls it a survivor.
  
  A server in read mode stops a Lightpanda that a killed server left running on the same cookie jar
  when it starts, and removes its socket folder.
  
  `turno browser doctor` warns when an identity that serves one session at a time
  (`"sharing": "session"`) is served by an mcp.toml server with `exclusive = false`, and says how to
  switch it to `"sharing": "tabs"`.
  
  The tab lock wait (10 seconds) and the idle release (5 minutes) of `"sharing": "tabs"` can be set
  per identity: `"tabLocks": { "wait": "30s", "release": "10m" }` in identity.json, or
  `turno browser set <id> --tab-lock-wait 30s --tab-lock-release 10m`. identity.json is now format
  9 and the turno-browser API is 1.8.
  
  The `light` humanize level moves the pointer on a visible arc (some 4 to 8% longer than the
  straight line) instead of an almost straight path. With humanize on, `browser_login` clicks into
  each field and types the value key by key; the keys go to Chrome only, never to a result, a
  recording or a log.
  
  When another element covers the target of a click, hover, type, select or drag before the call,
  and still covers it 300 ms later, the error names that element at once instead of after the 5
  second action timeout.
  
  Chrome keeps its third-party storage partitioning on, as a person's Chrome does: Playwright turns
  it off, and turno now passes Playwright's list of disabled features without it.

## 0.3.0

### Minor Changes

- e806948: `browser_batch`, useful action errors and the settle setting:
  
  - New tool `browser_batch`: runs up to 20 stock browser actions in order in one call, checks
    every action's arguments before running any, stops at the first failure, and returns one line
    per action and one snapshot at the end only when `snapshot` is true.
  - A `browser_click`, `browser_hover`, `browser_type`, `browser_select_option` or `browser_drag`
    that times out because of the element now says which element covers the target (role, name,
    a short selector and its buttons), or that the target is hidden (and by what), disabled,
    read-only or gone, and suggests the next step. Tool names and schemas are unchanged.
  - identity.json `settle` (like `"100ms"`) sets the wait after each action, Playwright's 500 ms
    by default; `--timeout-settle` still wins. In a local benchmark of 8 calls it cut the wall
    time of a form fill from about 1.8 s to 0.6 s.
- cc6b5b2: Browser identity module:
  
  - `identity.json` next to each identity's profile keeps its time zone, languages, locale and
    region fixed; Chrome gets them at every start (`--accept-lang`, `--lang`, and the time zone
    when it differs from the machine's). `turno identity add browser:<id>` pins a new identity to
    the current time zone and takes `--timezone`, `--locale`, `--languages`, `--region` and a
    health check; `turno identity show` and `turno identity set` read and change it
    (`turno browser show/set <id>` too). Without the file nothing changes.
  - A runtime lock (`{ nodePid, chromePid, pgid, startedAt }`) while an identity's Chrome runs: a
    second session gets a message naming the process and how to stop it instead of "Browser is
    already in use".
  - An optional session health check (a URL and a text or selector) marks a signed-out identity
    NEEDS_AUTH; tool calls then fail with a message that asks for `turno browser login <id>`.
  - Each captcha, "verify it's you" or block page an identity meets is logged per site (host name
    only); `turno browser reputation [<id>] [--json]` shows counts and trend.
  - `turno browser doctor [--fix] [--no-launch] [--json]`: Chrome and its version, a smoke launch,
    the desktop session, and per identity its settings, lock, sign-in and recent challenges, with
    a fix for each problem.
  - mcpd: `stop_grace` per server in `mcp.toml`, the wait between closing stdin and SIGTERM;
    5 seconds by default for turno-browser-mcp, the SDK's 2 seconds for every other server.
- 7779c38: Opt-in resource blocking and resource cache per identity, both off by default:
  
  - identity.json `block`: `trackers` (a built-in list of ad and analytics hosts), `types`
    (`image`, `media`, `font`) and `patterns` (host names or URL globs). The page itself is never
    blocked.
  - identity.json `cache`: keeps images, fonts, stylesheets and scripts on disk for that identity
    only (`maxSize`, default 100MB, least recently used first), following `Cache-Control`, never
    storing a response with `Set-Cookie` or a request with `Authorization`. Misses still go out
    through Chrome; hits are served from disk.
- 59309b5: `turno browser export <id> --out <file>` and `turno browser import <file> [--as <id>]` move an
  identity's cookies, localStorage and IndexedDB as one file encrypted with a passphrase (scrypt
  and AES-256-GCM), refused after its expiry and never holding vault credentials.
  `"keychain": "system"` in identity.json makes Chrome encrypt an identity's cookies with the OS
  keychain instead of Playwright's fixed mock key; the default is unchanged.
  turno-browser's API is now 1.2, which this turno requires.
- 85d9bff: Tab governor:
  
  - At most 8 pages stay open per session's browser; past that the least recently used one
    closes (never the agent's current tab). Popups that open while no tool call runs, such as a
    pop-under a page opens seconds after a click, are closed; a window the agent's own click opened
    stays.
  - A page unused for 5 minutes is parked on about:blank and stops running; the next call that uses
    it loads its page again. After 15 minutes unused it closes. The next tool result lists what was
    closed or parked, and tab lists mark parked tabs.
  - identity.json (format 2) takes `tabs` (`max`, `popups`, `park`, `close`) and
    `backgroundThrottling`; `turno-browser-mcp` takes `--max-tabs`, `--popups`, `--park-after`,
    `--close-after` and `--background-throttling`, which win over the file.
  - Background tabs keep running at full speed by default, as before: measured, dropping
    Playwright's switches alone has no effect while focus emulation is on, and turning both off
    stalls actions on a tab that is not in front. `backgroundThrottling` turns both off and brings
    the agent's tab to the front before each call.
- 50dd77c: Credential vault for browser identities: `turno browser vault add|list|remove|submit`
  stores a username, a password and an optional TOTP secret per site in the OS secret store, and
  the new `browser_login` tool fills them into the site's sign-in page without the agent ever
  seeing them. Results and errors are redacted, values are bound to the site's origins, and the
  form is submitted only when the identity opts in. turno-browser's API is now 1.1, which this
  turno requires.
- fa324c0: Cross-package contracts:
  
  - turno-browser exports its public API as a typed `api` object with `API_VERSION` (1.0).
    turno-cli checks it when it loads the package: a turno-browser that is too old (0.2 and older
    have no `API_VERSION`) or too new stops `turno browser` and `turno identity browser:<id>`
    with one line naming what to update, instead of failing later.
  - mcpd sends every `tools/call`, from 2025-11-25 sessions and 2026-07-28 requests alike,
    through one call middleware: the profile's tool filter, then the call log, then the session id.
    Refusals and call log records are unchanged.
  - Each relayed `tools/call` carries `_meta["io.turno/session"]`, an opaque id that is stable for
    one agent session and different for every other. turno-browser-mcp hands it to its own tools
    (`session` in their context); the Playwright tools are unaffected.
- 5b46749: Browser lifecycle:
  
  - `turno-browser-mcp` passes a generated Playwright MCP `--config` that closes Chrome after 15
    minutes without a tool call, headed too; the next call opens it again with the same profile.
    `TURNO_BROWSER_IDLE` changes the limit (`"10m"`, `"0"` keeps Chrome open); `--idle-timeout`
    and a `--config` of your own still win. Flags and tool names are unchanged.
  - On start it closes a Chrome that an earlier, killed run left open on the same profile (only
    a Chrome browser process for exactly that profile whose parent is gone), and on stdin close,
    SIGTERM or SIGHUP it closes Chrome within about 2.5 seconds, forcefully if needed.
  - mcpd stops a quiet `session` server under critical memory pressure even while its session
    lives; the next call starts it again. `turno mcp top` counts the process groups a server's
    children lead, so a browser's helpers always count.
  - Docs: one recommendation for browsers, a `shared` server with `exclusive = true` per identity
    (the block `turno identity add` prints), instead of `scope = "session"`.
- 0537fc1: `turno-browser-mcp` is now the MCP server host instead of a wrapper that ran the Playwright MCP
  program bundled in `patchright-core`. It launches Chrome itself through one engine
  module, serves stdio with the MCP SDK, and runs every stock tool through upstream's tool
  backend, so the 25 tool names and input schemas, every flag, `TURNO_BROWSER_IDLE`, the idle
  close, the orphan sweep and the bounded shutdown work as before. `--port` keeps upstream's HTTP
  server. `initialize` now reports `turno-browser` and its version. A registry for turno's own
  tools is in place (no new tools yet). `@modelcontextprotocol/sdk` is now a dependency.

### Patch Changes

- 01d17db: The idle limit no longer closes Chrome in the middle of a tool call. It counted from the start of
  the last call, so a call that took longer than `TURNO_BROWSER_IDLE` (a slow page, a busy machine)
  failed with "Target page, context or browser has been closed". It now stops while a call runs and
  counts from the end of the last one.
- 2948759: The package homepage is now https://turno.wimo.dev.
- cf29953: The example time zone in the message for an invalid identity.json and in the help of
  `turno identity` is now `Europe/Madrid`.
- 5566437: Every package has a README that tells the same story as the site. turno-cli's follows the
  order of turno.wimo.dev and lists what the browser gained; turno-browser's is organized around
  what the package does (identities, the credential vault, session export and import, tab limits,
  `browser_batch`, blocking and cache, health and doctor); turno-core's says what the shared
  package is for; turno-fonts' shows the status line and how `turno ui install` uses the font.
  Each links to its page on turno.wimo.dev and to the releases.
- a0bfce8: New package `turno-core` with what turno-cli and turno-browser share: turno's paths, the secret
  store (macOS Keychain, Linux Secret Service) and the process helpers. Both packages
  now depend on it instead of keeping their own copies; behavior is unchanged.
- Updated dependencies [2948759]
- Updated dependencies [5566437]
- Updated dependencies [a0bfce8]
  - turno-core@0.1.0

## 0.2.0

### Minor Changes

- c0b33e0: Neutral engine ids for `turno browser bench`, and a README demo of the current CLI.
  
  - `turno browser bench` names its engines by browser and mode: `chrome-headed`,
    `chrome-headless`, `chrome-baseline` and `firefox`. The old ids (`patchright-chrome-headed`,
    `patchright-chrome-headless`, `playwright-stock`, `camoufox`) are still accepted by `--engine`,
    and the report (table and `--json`) uses the new ones. turno-cli keeps working with an older
    turno-browser.
  - `turno doctor` and the status screen recognize turno's own status line when its path is
    quoted (as `turno demo` writes it), and show any other status line command without quotes,
    with ~ for your home folder and cut to fit the row.
  - The README demo is recorded from `turno demo` in a throwaway HOME and shows the status screen,
    `turno init --dry-run`, profiles, the profile picker, `turno doctor` with its fix lines,
    `turno mcp list` and `turno limit show`.
- b3cfa89: A lighter default install and a locked dependency tree.
  
  - `npm install --global turno-cli` no longer pulls in `turno-browser` and `turno-fonts`
    (about 52 MB down to 27 MB). `turno ui install` downloads the status line font and checks
    each file against its pinned SHA-256. Install the browser package yourself when you want it:
    `npm install --global turno-browser`; `turno browser` and `turno identity` say so when it is
    missing, and find it in the global npm folder.
  - `turno-cli` and `turno-browser` ship an `npm-shrinkwrap.json`, so an install from npm gets
    exactly the dependency versions that were tested. No package in either tree runs an install
    script, and CI checks it.
  - `turno browser` is a developer diagnostic for browser engine compatibility. `browser bench`
    asks before it opens Chrome on third-party test pages, and without a terminal it needs
    `--yes` (`--json` alone no longer runs it). `--only-urls` replaces `--no-detectors`, which
    still works. `turno browser` and `turno identity` accept `--help` after any subcommand and
    reject unknown flags.
  - `turno-browser-mcp` refuses `--port` or `--host` together with `--identity`, which would
    serve a signed-in browser over HTTP; pass `--allow-http-identity` to accept that, and it then
    listens on 127.0.0.1 only.
  - An empty `turno identity` suggests `turno identity add ...` instead of the old
    `turno accounts add ...`.

## 0.1.1

### Patch Changes

- 35a3c4a: The README links to the `turno-cli` package, the name the CLI is published under.
- ce52d03: The repository moved to `github.com/wimo-dev/turno`. turno-browser is listed in the MCP
  Registry as `io.github.wimo-dev/turno-browser`.

## 0.1.0

First public release: an MCP server that drives your installed Google Chrome with a persistent
profile per identity (`turno-browser-mcp --identity <name>`), headed by default, plus the
`turno browser bench` checks.
