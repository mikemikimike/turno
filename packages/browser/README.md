# turno-browser

**A browser your agents use with your accounts. It signs in with your passwords, codes and
passkeys without showing them to the model, and leaves the clicks that matter to you.**

An MCP server that lets a coding agent drive the Chrome installed on your machine (or Brave or
Edge), with one persistent profile per identity. You sign in to a site once, by hand, and the agent works in
that same signed-in browser afterwards.

![Two accounts, each with its own Chrome profile, and a third identity an agent drives through the gateway](https://raw.githubusercontent.com/wimo-dev/turno/main/docs/assets/browser-identities.png)

```sh
npm install --global turno-browser
turno-browser init
```

It runs on macOS, Linux and Windows 10 and 11 (x64).

`init` asks a name for the identity, opens Chrome so you sign in by hand once, and gives the
identity to your agent. Each step is also a command of its own: `turno-browser add`, `login` and
`setup`. With `--identity`, `--agent` and `--yes` it runs without a terminal, and `--json` prints
one report of what it did. On a machine with no Chromium-based browser,
`turno-browser install-browser` downloads Chrome for Testing into your user cache, with no admin
rights.

No Node on the machine? Each [GitHub release](https://github.com/wimo-dev/turno/releases) of
turno-browser also has a standalone executable for macOS (Apple silicon and Intel) and Linux, with
`SHA256SUMS` and build provenance attestations; a Windows one is experimental.
[Install without Node](https://turno.wimo.dev/docs/browser/get-started#install-without-node) has
the steps.

The docs are at [turno.wimo.dev/docs/browser](https://turno.wimo.dev/docs/browser), starting with
[Get started](https://turno.wimo.dev/docs/browser/get-started), and the whole tour is at
[turno.wimo.dev/browser](https://turno.wimo.dev/browser).

## See it work

<table>
<tr>
<td valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://turno.wimo.dev/browser-side-panel-dark.png">
  <img src="https://turno.wimo.dev/browser-side-panel.png" alt="The side panel in the agent's own Chrome window, showing the step the agent runs or the step it waits for you to do" width="300">
</picture>
<br>
The side panel in the agent's own window: the step it runs now, the ones before it, and an amber
card when it waits for you.
</td>
<td valign="top">
<img src="https://turno.wimo.dev/browser-teach-review.png" alt="The side panel's review of a taught sign-in: the Username field (13 characters typed, asked at each run with that value as default), the Password field marked as never kept, and a click on Login, each with a name to edit and a button to remove it, then Save flow and Discard" width="300">
<br>
Teach mode's review: what you typed shows only as its length, and the password is never kept.
</td>
</tr>
</table>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://turno.wimo.dev/browser-live-view-panel-dark.png">
  <img src="https://turno.wimo.dev/browser-live-view-panel.png" alt="The live view: the agent's tab on a checkout form, with the agent's current step or its request to you, next to Pause and Hand back" width="900">
</picture>

The live view: the agent's tab with each action drawn in its own color, the timeline of its
steps, Pause and Hand back.

## Measured

Each number compares the same task two ways, on the date shown. The docs say how each was
measured, with the result file where there is one.

| What | Before | After | Measured | Method |
|---|---|---|---|---|
| Chrome's memory in a five-tab session, with the defaults and then in low-resource mode while the agent works | about 875 MB | about 385 MB | 2026-11-30 | [How the memory was measured](https://turno.wimo.dev/docs/browser/tabs#what-it-saves) |
| One snapshot of the Hacker News front page, whole and compact; every element the agent can act on kept its ref | 12,238 tokens | 3,786 tokens | 2026-11-25 | [How the snapshots were measured](https://turno.wimo.dev/docs/browser/actions#snapshots) |
| A click at the median on the local evaluation suite, before and after the wait that ends when the page is done | 842 ms | 419 ms | 2026-11-30 | [How the wait was measured](https://turno.wimo.dev/docs/browser/actions#actions) |
| A flow replayed on five changed versions of a form: clicks on the wrong element in 45 steps, before and after each step checked its element; a step whose element changed is refused | 3 | none | 2026-11-30 | [How the replays were measured](https://turno.wimo.dev/docs/browser/flows#the-element-must-be-the-same-one) |

## Why

- **Your agent opens a browser that is not signed in.** Here each identity is a real Chrome
  profile that keeps its cookies: you sign in by hand once, and the agent starts where you left
  off.
- **Passwords should not pass through a model.** A vault in the OS secret store keeps passwords,
  one-time code secrets and passkeys per site. `browser_login` signs in with them, and the values
  are hidden from every result.
- **The clicks that pay or send should be yours.** A click that would place an order, pay, send,
  publish or confirm a deletion is not made: the agent asks you. A password, a captcha or a
  second factor comes to you the same way, and the agent never gets what you typed.
- **A browser left open eats the machine.** Tabs are capped, parked and closed, Chrome closes
  when nobody is using it, and it closes with the agent that started it. Under memory pressure a
  low-resource mode turns on by itself.
- **Your agent works the same page out every time.** Every session is saved as a flow, and you
  can teach one by doing the task once. A replay runs the steps without working the page out, and
  each step checks that it acts on the same element it was recorded on.

It has no account, no server of its own and no telemetry.
[What leaves your machine](https://turno.wimo.dev/docs/browser/what-leaves-your-machine) lists
every way data can go out besides the sites you open, and what never leaves.

## Where it sits

A driver moves the browser. turno-browser is the layer above it: it decides which browser that
is, whose session it carries, which secrets reach the page and never a result, which clicks wait
for you, how long it stays open and what the model gets to see. It serves the Playwright MCP
tools and flags (`browser_navigate`, `browser_click`, `browser_snapshot` and the rest) on your own
Chrome, headed by default.
[Browser tools compared](https://turno.wimo.dev/docs/browser/alternatives) says when another tool
is the better choice.

## What you get

Each row is a feature, what it does, and the command, flag or tool that goes with it. The
settings are worked out at every launch and never written into `identity.json`;
`turno-browser show <id>` lists each value and where it came from.

### Signed in, safe, light and repeatable

| | |
|---|---|
| [Identities](https://turno.wimo.dev/docs/browser/identities) | one real Chrome profile per identity, with its time zone, languages and locale fixed: `turno-browser add <id>`, then `turno-browser login <id>` to sign in by hand once; the cookies stay in the profile, and one Chrome runs per identity |
| [Credential vault](https://turno.wimo.dev/docs/browser/vault) | `turno-browser vault add <id> <site>` keeps a username, a password and a one-time code secret per site in the OS secret store; `browser_login` fills them only on that site's own addresses and submits the form, and the values are hidden from every result. A password or a one-time code never comes back to the agent, whoever typed it |
| [Passkeys](https://turno.wimo.dev/docs/browser/vault#passkeys) | a vault site holds up to 8 passkeys, next to its password or alone; `browser_login` signs in with one, and the result names it by its label with no key material. One gets in with `browser_passkey_register` (the agent), `turno-browser vault passkey add <id> <site>` (you, in a window) or `vault passkey import`. One goes out only by your hand: `vault passkey export` writes a site's passkeys as a password-protected Bitwarden export or as KeePassXC `.passkey` files, and no MCP tool exports one |
| [Steps only you may do](https://turno.wimo.dev/docs/browser/live-view#when-the-agent-asks-for-you) | `browser_request_human` brings the tab to you with a banner for a password, a captcha, a code or consent; the agent waits, and never gets what you typed. A page that asks for a passkey the vault cannot answer is handed to you the same way, for Touch ID, your phone or a security key |
| [The last click is yours](https://turno.wimo.dev/docs/browser/live-view#the-last-click-is-yours) | the agent does not click a button that places an order, pays, sends, publishes or confirms a deletion: it asks you, and the banner says what the click does (`--last-click false` lets it click) |
| [Tabs and lifecycle](https://turno.wimo.dev/docs/browser/tabs) | at most 8 pages, parked after 5 minutes unused, closed after 15; Chrome closes after 15 minutes without a call, and the next call opens it with the same profile. `turno-browser set <id> --tabs-max 12 --tabs-park 10m` changes a limit, and a low-resource mode turns on by itself under memory pressure |
| [Flows and replay](https://turno.wimo.dev/docs/browser/flows) | every session is saved as a flow; `browser_replay` runs it again with parameters, and `turno-browser replay <id> <flow>` runs it without an agent. Before a step runs, its element must match the recorded one (role, name, label, landmark and page), or the replay stops and says what differs |
| [Teach mode](https://turno.wimo.dev/docs/browser/teach-mode) | do a task once in the identity's Chrome window, from the side panel's Teach a flow or `turno-browser teach <id> --name <flow>`, and it is saved as a flow: what you type becomes a parameter, a password field keeps no value, a vault sign-in becomes one `browser_login` step, and in the side panel you review the steps before saving |

### See it and steer it

| | |
|---|---|
| [Side panel](https://turno.wimo.dev/docs/browser/live-view#the-side-panel-in-the-agents-window) | in a Chrome with a window that turno starts, Chrome's side panel shows what the agent does next to the page: its steps, Pause and Hand back, and a card when it waits for you. A small extension with the `sidePanel` permission only (`--side-panel false` leaves it out) |
| [Live view and take-over](https://turno.wimo.dev/docs/browser/live-view) | `turno-browser live <id>` opens a panel on 127.0.0.1 to watch from another window: the agent's tab, with each kind of action drawn in its own color, next to a timeline of its steps. Click or type on it, or in the agent's Chrome, and the agent waits; the browser goes back to it 5 seconds after your last input, and it is told what changed |
| [The agent cursor](https://turno.wimo.dev/docs/browser/agent-cursor) | when you can see the browser, Chrome itself highlights the element the agent acts on and shows a ripple for each of its clicks, drawn above the page; `turno-browser set <id> --cursor on` draws an arrow with the agent's name and a badge in the page |
| [Notifications](https://turno.wimo.dev/docs/browser/live-view#notifications) | a system notification when the agent waits for you (a person step, a passkey prompt, a captcha no solver answers) and when a long run ends, with nothing to install; the text goes through the same redaction as the results (`--notify false` stops them for an identity) |
| [Spanish interface](https://turno.wimo.dev/docs/browser/identities#defaults) | with a Spanish locale (`es`, `es-MX`, `es-419`), the live view, the banner and Done button of a person step, the agent cursor's badge and the page `login` opens are in Spanish; tool results and the command line stay in English. `turno-browser set <id> --locale es-MX` |

### Less to read, fewer round trips

| | |
|---|---|
| [Compact snapshots](https://turno.wimo.dev/docs/browser/actions#snapshots) | every element the agent acts on and the text a reader needs, the rest left out (Hacker News front page: 12,238 to 3,786 tokens, measured on 2026-11-25); a page still too long comes back as a table of contents that `browser_read` reads by part, and an action that stays on the page answers with what changed |
| [`browser_batch`](https://turno.wimo.dev/docs/browser/actions#actions) | up to 20 actions in one call, each with an optional check of what the page must show after it; the first that fails stops the batch with a stable code, such as `ELEMENT_COVERED` naming the element in the way, and a snapshot |
| [Faster steps](https://turno.wimo.dev/docs/browser/actions#actions) | the wait after a click, key press or typed text ends once the page has answered its requests and drawn two quiet frames, never later than a cap that `turno-browser set <id> --settle 100ms` lowers: a click went from 842 ms to 419 ms at the median on the local evaluation suite (2026-11-30) |
| [Natural language actions](https://turno.wimo.dev/docs/browser/natural-language-and-captchas#natural-language-actions) | `browser_act` carries out a short instruction, `browser_extract` reads data off the page as JSON and `browser_observe` proposes the calls without running them; the server takes the first that answers of your client's model (MCP sampling), `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` in the environment, and the Claude Code CLI or Codex on the PATH with your own login |
| [Captcha solving](https://turno.wimo.dev/docs/browser/natural-language-and-captchas#captcha-solving) | with a solver key in `identity.json` or the environment, `browser_solve_captcha` sends a reCAPTCHA v2, hCaptcha or Turnstile widget's public site key and the page address to the solver service and puts the token back in the page; without one, the captcha goes to you |

### Your accounts stay yours

| | |
|---|---|
| [Several agents, one browser](https://turno.wimo.dev/docs/browser/sharing) | several agent sessions use one identity's Chrome at once when they reach the same server (turno's gateway, or `turno-browser do`), each in its own tabs, and `browser_close` closes only its own; `turno-browser set <id> --sharing session` serves one session at a time |
| [Cookies and storage](https://turno.wimo.dev/docs/browser/vault#cookies-and-stored-tokens) | the `storage` tools read and set cookies, localStorage and sessionStorage and save the storage state, with the values that keep you signed in read as `[masked]`; a random-looking session value is hidden from every other result too, `document.cookie` included |
| [Identity policy](https://turno.wimo.dev/docs/browser/policy) | the domains an identity's tabs may show, the features that are off for good, whether sign-ins submit themselves and who adds passkeys: `turno-browser set <id> --policy-file <file>`. Only the command line writes it; no tool of the agent can change it |
| [Session health and reputation](https://turno.wimo.dev/docs/browser/identities#session-health) | `login` finds a page that shows you are signed in and keeps it as the identity's check; with one you set (`--health-url`, `--health-text`), a signed-out identity makes tool calls ask you to run `login` again. `turno-browser reputation <id>` counts each captcha, "verify it's you", block or locked account per site (English, Spanish and Portuguese pages, and the block pages of the big bot-protection vendors), with the host name only |
| [What leaves your machine](https://turno.wimo.dev/docs/browser/what-leaves-your-machine) | no account, no server of its own and no telemetry; besides the sites you open, data leaves only through the features that page lists, such as a natural language action to the model that answers it, and vault credentials go only to the site they belong to |

### The browser you want

| | |
|---|---|
| [Chrome, Brave or Edge](https://turno.wimo.dev/docs/browser/identities#choosing-the-browser) | an identity opens in Google Chrome unless you name Brave or Edge (`turno-browser add <id> --browser brave`); on a machine with none of them, `turno-browser install-browser` downloads Chrome for Testing into your user cache, with no admin password |
| [Attach to your own Chrome](https://turno.wimo.dev/docs/browser/engines#attach-to-your-chrome) | `turno-browser set <id> --attach auto` connects to the Chrome you already have open instead of launching one, and leaves your own tabs alone; Chrome asks you to allow each connection |
| [Read mode](https://turno.wimo.dev/docs/browser/engines#read-mode-lightpanda) | `turno-browser set <id> --engine lightpanda` runs the identity on Lightpanda, which you install, to read pages fast and with little memory: after three test pages it held 80 MB against 1,160 MB for a headless Chrome (2026-11-30); tools that need a layout are refused |
| [Camoufox](https://turno.wimo.dev/docs/browser/engines#camoufox) | `turno-browser set <id> --engine camoufox` runs the identity on Camoufox, a Firefox build, with its own profile; you install it and keep it up to date |
| [Proxy and user agent](https://turno.wimo.dev/docs/browser/network#network-and-user-agent) | `--proxy-server <url>` sends an identity through its own HTTP or SOCKS proxy, with its password in the secret store, and checks where it exits (at most one request a day to GeoJS). Without one, Chrome follows the system's proxy and `show` names it; a headless Chrome gets a user agent built from your installed Chrome, once `login` has read its client hints |
| [Lighter pages](https://turno.wimo.dev/docs/browser/network#blocking-and-the-resource-cache) | `turno-browser set <id> --block-trackers true --block-types image,media --cache` blocks trackers, images, media or fonts and keeps images, fonts, stylesheets and scripts on disk for that identity |
| [Human-like input](https://turno.wimo.dev/docs/browser/actions#human-like-input) | the pointer travels a curve, the button stays down for a moment and text is typed key by key; by default the level follows the page: off on localhost and for reading, light to act, full on sign-in, payment and support pages. `--humanize off\|light\|full\|adaptive\|auto` |

### Move it, script it, remove it

| | |
|---|---|
| [Session export and import](https://turno.wimo.dev/docs/browser/moving-a-session) | `turno-browser export <id> --out <file>` writes the cookies, site storage and the identity's settings in one file encrypted with a passphrase you type, and `turno-browser import <file>` reads it on another machine; it expires after 7 days unless you choose up to 90, and `--with-vault`, which runs only in your own terminal, adds the identity's vault to the file |
| [From the shell](https://turno.wimo.dev/docs/browser/actions#from-the-shell) | `turno-browser do <id> open`, `snapshot`, `click`, `type`, `read`: the same browser and rules, as shell commands |
| [From your code](https://turno.wimo.dev/docs/browser/library) | `turno-browser/page`: the compact snapshot, the changes after an action and the adaptive wait, on a Playwright or patchright page your own program drives, with no server |
| [Recordings](https://turno.wimo.dev/docs/browser/flows#recordings-and-traces) | every session's actions saved as a flow, and a screenshot after each action, under a 200MB cap and none of a page a vault sign-in or a secret went into, until it navigates; `turno-browser record <id>` shows what the identity records and where |
| [doctor, status and show](https://turno.wimo.dev/docs/browser/identities#doctor) | `turno-browser doctor` checks the browsers, a test launch and every identity, and `--fix` clears stale locks; `status` shows each identity at a glance (who holds it, its vault's sites, the agents that have it), and `show` prints every setting and default with where it came from |
| [Set up by a script, removed cleanly](https://turno.wimo.dev/docs/browser/reference/cli#turno-browser-remove) | `turno-browser init` with `--identity`, `--agent`, `--yes` and `--json` sets an identity up without a question and prints one report of what it did; `turno-browser remove <id>` stops what runs, takes the identity out of each agent, deletes its vault credentials, profile, flows and exports, and checks that nothing is left |

## On its own, or with turno

**On its own.** turno-browser is its own package: it does not need turno. `turno-browser setup
<agent>` prints the config for Claude Code, Codex, Cursor, Copilot or Gemini (or a generic JSON
entry), and writes nothing. The agent then runs `turno-browser-mcp --identity <id>` when it needs
the browser. From a terminal, `turno-browser do` reaches the same browser through a background
server it starts on demand:

```sh
turno-browser do school open https://example.com
turno-browser do school snapshot
turno-browser background stop school
```

**With [turno](https://www.npmjs.com/package/turno-cli).** turno's gateway runs one browser
server for every session of every agent and stops it when nobody uses it. `turno browser
<command>` and `turno identity ... browser:<id>` run the same commands and add what turno has,
like the `mcp.toml` block. See the guide
[Let an agent use my signed-in browser](https://turno.wimo.dev/docs/guides/signed-in-browser).

`turno-browser --help` lists every command by section, and the
[reference](https://turno.wimo.dev/docs/browser/reference/cli) has the help of each one.

## Identities

Each identity keeps, next to its profile, an `identity.json` with what should not change between
sessions: time zone, languages, locale, region, and an optional session health check.

```sh
turno-browser add school --languages es-MX,es,en
turno-browser set school --health-url https://mail.example.com/ --health-text Inbox
turno-browser show school
```

The settings are applied at every Chrome start, and one Chrome runs per identity: a second
server gets a message that names the process holding it. With a health check, a signed-out
identity is marked `NEEDS_AUTH` and tool calls ask for `turno-browser login <id>` instead of
failing on a login page.

With a Spanish locale (`es`, `es-MX`, `es-419`), what a person sees in the browser comes in
Spanish: the live view, the banner of a step that is yours and the welcome page of `login`.
`turno-browser remove <id>` shows what goes and asks before it deletes, and takes the identity
out of each agent that has it.

## Credential vault

An identity can keep a username, a password, a TOTP secret, extra fields (a PIN, an account code,
a profile to choose: `--field <name>[:choice]`) and passkeys per site in the OS
secret store (macOS Keychain, Linux Secret Service, or files encrypted with DPAPI for your user
on Windows), never as plain text. The `browser_login` tool signs in with them on that site's
sign-in page:

```sh
turno-browser vault add school mail --url https://mail.example.com/login --totp
turno-browser vault passkey add school mail
turno-browser vault list school
```

- **Bound to the site.** The tool fills only when the page is on an origin given with `--url`,
  and only into frames of those origins.
- **Never in a result.** From the server's first call, before anything was filled, every result
  and error shows `[vault: ...]` in place of a vault value: snapshots, network requests and
  console messages.
- **Never in the process list.** The username is asked on a terminal, or read from the first
  line of stdin with `--username-stdin`; `--username <name>` still works, with a warning.
- **Password fields too.** A password or a one-time code never comes back to the agent,
  whoever typed it: a snapshot shows `[sensitive field]`, and `browser_type` refuses those
  fields. Network results keep the names of credentials (Authorization and Cookie headers,
  token, session and password fields) and show `[redacted]` for their values.
- **It submits.** The tool submits the filled form and the result says so, without the values;
  `turno-browser vault submit school confirm` makes it stop after filling, so the agent clicks
  the sign-in button.
- **Passkeys.** A site keeps up to 8 passkeys (ECDSA P-256, ES256), next to its password or
  alone. `browser_login` signs in with one through Chrome's virtual authenticator, on that tab
  and for one sign-in, and the result names the passkey by its label and never carries key
  material. `method: "auto"` uses a passkey when the page offers one or the site has no
  password.

A passkey gets into the vault three ways, ES256 only:

- **The agent registers one.** Signed in to the site and on its add-a-passkey page, the agent
  calls `browser_passkey_register`; the page creates the passkey, the vault stores it, and the
  key never reaches the agent. A policy with `"passkey": { "register": "person" }` leaves this to
  you.
- **You add one in a window.** `turno-browser vault passkey add <id> <site>` opens the
  identity's Chrome on the site; add a passkey on its security page and the window closes once
  it is stored.
- **You import one.** `turno-browser vault passkey import <id> <site> --from <file> --format
  bitwarden|keepassxc` reads a Bitwarden JSON export (password-protected or not) or a KeePassXC
  passkey export once, and keeps no copy of the file.

`vault passkey list` shows each passkey's label, relying party and last use, never a key, and
`vault passkey rm` deletes one from the vault (remove it on the site's security page too).
Passkeys go out only by your hand: `vault passkey export` writes a site's passkeys as a
password-protected Bitwarden export or as KeePassXC `.passkey` files (in the clear, with
`--plaintext`); no MCP tool exports one. Both copies then sign in, so delete the file once
imported, and remove the passkey from the vault when you meant to move it.

The threat model is in
[SECURITY.md](https://github.com/wimo-dev/turno/blob/main/SECURITY.md#the-credential-vault).

## A browser that cleans up

| What | Default |
|---|---|
| Pages open per session's browser | at most 8; past that the least recently used closes, never the agent's current tab |
| Popups that open while no tool call runs | closed; a window the agent's own click opened stays |
| A page unused for 5 minutes | parked on `about:blank`; it loads again when the agent uses it |
| A page unused for 15 minutes | closed |
| Chrome with no tool call for 15 minutes | closed; the next call opens it with the same profile |
| Memory pressure as Chrome starts | the low-resource preset: at most 2 pages, parked after 2 minutes, Chrome closed after 5 idle minutes, and the back/forward cache off |

```sh
turno-browser set school --tabs-max 4 --tabs-popups keep --tabs-park 2m --tabs-close 0
turno-browser set school --resources low
```

What was closed or parked is listed at the end of the next tool result. When the agent that
started it exits, Chrome closes too. In low-resource mode, a five-tab session went from about
875 MB to about 385 MB while the agent worked (measured 2026-11-30,
[how](https://turno.wimo.dev/docs/browser/tabs#what-it-saves)). `--resources low` keeps the
preset on, and `--resources normal` keeps it off even under memory pressure.

## Move a session

```sh
# asks for a passphrase twice
turno-browser export school --out school.session --expires 2d
turno-browser import school.session --as school-laptop
```

The file holds the identity's cookies, localStorage and IndexedDB and its settings
(identity.json), encrypted with the passphrase (12 characters or more; scrypt and AES-256-GCM),
and is refused after its expiry (7 days by default, at most 90). It holds the vault only with
`--with-vault`: then every value of the vault (passwords, TOTP secrets, passkeys) is in the file,
which with its passphrase signs in to each of its sites, and once imported both copies of each
passkey sign in (some sites may flag a clone when their sign counts diverge). Import lists each setting it changes (old and new value) before it applies them,
leaves out the ones that belong to the machine (`browser`, `attach`, `keychain`, an engine other
than chrome) or use secret store items, keeps the identity's own policy unless `--take-policy`,
and asks first when a change sends data elsewhere or lets the agent do more.

## Acceptable use

Use it with your own accounts, on sites whose terms allow automated access by you, and at a
human pace. Do not use it to get around access controls, paywalls or rate limits, to scrape at
scale, or to access accounts that are not yours. Captcha solving runs only with a solver key you
configure, and then it is for your own accounts only. You are responsible for how you use it. The software is provided "as is", without warranty (Apache License 2.0).

## License

Apache-2.0. Patchright and Playwright are Apache-2.0 and install as regular npm dependencies.
