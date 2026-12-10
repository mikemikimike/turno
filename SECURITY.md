# Security policy

## Reporting a vulnerability

Report it privately through GitHub: **Security > Report a vulnerability** on this repository
(private vulnerability reporting). That is the only channel; please do not open a public issue,
discussion or pull request for a vulnerability.

What to include: the version (`turno version`), OS, the component (CLI, gateway, status line,
accounts bridge, browser), steps to reproduce, and the impact you see. Remove tokens, Keychain
values and personal paths from logs before you send them.

What to expect:

| Step | Target |
|---|---|
| Acknowledgement | 3 working days |
| Triage and severity | 7 days |
| Fix for high and critical issues | 30 days |
| Coordinated disclosure | at most 90 days after the report, earlier once a fix ships |

Fixed issues get a GitHub security advisory and, where it applies, a CVE requested through
GitHub. Reporters are credited unless they ask not to be.

### Fixes and releases

The changeset of a security fix names the advisory and the CVE, for example "Fix token leak in
the gateway log (GHSA-xxxx-xxxx-xxxx, CVE-2026-12345)", so the release notes (each package's
`CHANGELOG.md` and the GitHub release) list every vulnerability that release fixes. A fix for
a vulnerability that is not public yet ships first and the changelog entry is completed when
the advisory is published.

**Reports written with AI tools** are welcome if you say so in the report, you have verified the
finding yourself, and the proof of concept is real. Invented or unverified findings waste the
maintainer's time; reporters who send them repeatedly are blocked.

## Supported versions

During 0.x only the latest minor release gets security fixes. Upgrade with `turno upgrade`.

## Security model

turno runs on your machine, as your user, and handles credentials of several accounts. This
is what it stores, what it trusts, and what it does not protect against.

### What turno stores

| Data | Where | Protection |
|---|---|---|
| Agent logins (one per profile) | each agent's own config dir, e.g. `~/.claude-<profile>` | written by the agent itself; turno never reads, copies or proxies them |
| MCP server secrets | macOS Keychain or Linux Secret Service (`secret-tool`), items `turno/<server>/<key>` | read at use time, passed on stdin (never in a command line), never logged |
| OAuth tokens of remote MCP servers | the same secret store, items `turno/oauth/<server>@<variant>` | never in a file or a log; refreshed by mcpd and sent only to that server's own origin |
| Master gateway token | `~/.local/state/turno/mcpd.token` | file mode 600; used by turno only, for mcpd's own endpoints; never written into an agent config |
| Per-profile gateway tokens | nowhere for Claude Code and Codex (their configs run `turno mcp headers`, which derives the token when the agent connects); `~/.local/state/turno/mcpd-tokens/<profile>.token` for Copilot CLI and Cursor CLI profiles and for agents set up by hand from `turno mcp config` | file mode 600; each one holds that profile's own token, derived from the master token |
| Browser identities | `~/.local/share/turno/browser/<identity>` | live cookies of the sites you signed into: treat as credentials. By default Chrome encrypts them with a fixed public key (`--use-mock-keychain`), so anyone who can read the folder can read them; `"keychain": "system"` in identity.json uses the OS keychain's key instead, so a copy of the folder (a backup, a synced disk) does not hand over the sessions; changing it signs the identity out, so export first and import after |
| Session exports (`turno-browser export`, or `turno browser export`) | the file you name, mode 600 (a file replaced with `--force` too) | cookies, localStorage and IndexedDB of an identity, and its settings (identity.json, which names secret store items but never holds them), encrypted with your passphrase (scrypt, AES-256-GCM); import refuses one past its expiry (default 7 days) and, before it derives a key, one whose header asks for other key derivation settings, IV or tag length than export writes; the vault only with `--with-vault`, which puts every value of the identity's vault in the file (passwords, TOTP secrets, passkeys and their sign counts), so the file and its passphrase together sign in to each of its sites, and import writes them into the target machine's secret store |
| Browser vault credentials (username, password, TOTP secret per site) | the same secret store (on Windows, DPAPI-encrypted files in `%LOCALAPPDATA%\turno\secrets`), items `turno-browser/vault/<identity>/<site>` | never in a file, a log, a tool result or a snapshot; the index `<identity>.vault.json` (mode 600) holds only site names, origins and the submit policy |
| Chrome profiles for `turno open` | `~/.local/share/turno/chrome/<profile>` | the claude.ai session of each profile |
| Installed MCP servers | `~/.local/share/turno/servers/<name>/` | folders mode 700; exact versions, no install scripts unless `--allow-scripts` |
| Usage, run records, exhausted marks, logs, caches, `mcpd-clients.json` | `~/.local/state/turno/` | folders 0700, files 0600; no secrets |
| Tool call log | `~/.local/state/turno/logs/calls.jsonl` | mode 600; tool names, profiles, agents, durations, sizes and redacted errors, never arguments or results; `call_log = false` under `[mcpd]` turns it off |
| Backups of the files turno changes | `~/.local/state/turno/backups/` | folders 0700, files 0600; they can hold literal secrets that were in those files; pruned after 30 days, keeping the newest 10 (`turno undo --prune` by hand) |
| Accounts bridge audit log | `~/.local/state/turno/audit.jsonl` (mode 600) | append-only and hash-chained; prompts, results and the policy decision of each delegated task |

On macOS, turno's Keychain items trust `/usr/bin/security`, so mcpd can read a secret when it
starts a server, in the background, without a Keychain dialog. The price: any process running
as you can read those items without a prompt too, as it could a mode 600 file. They are still
encrypted at rest and stay out of backups, dotfile repositories and config diffs. A value
longer than one `security` command line (about 4 KB, such as an OAuth record with large
tokens) is kept in several items named `<name>#part:<id>:<n>`, which the item itself points at
with their SHA-256. The Linux
Secret Service has no per-application access control, so an unlocked collection is the same.
On Windows (turno-browser), each item is a file in `%LOCALAPPDATA%\turno\secrets` encrypted
with DPAPI for the current user: only that user can decrypt it (on that machine, unless the
account has a roaming profile), any process running as that user can, and the value reaches
Windows PowerShell on stdin, never in a command line.
Machines without a secret store (most servers and containers) use `env:` references in
`mcp.toml` instead, or name a secret helper with `TURNO_SECRET_STORE=command:<absolute path>`:
a program of the person's own that then holds every item above (the vault included), gets
the item name as an argument and the value only on stdin or stdout, and is trusted as much as
the store it replaces. turno never falls back to the system store when the helper fails.

`turno mcp import` shows secrets masked and stores nothing until `--write`. With
`--move-secrets` it moves env and header secrets to the secret store; secrets in a server's
args or URL query string stay literal in `mcp.toml`, since they cannot come from the store.

turno does not intercept, store or forward model traffic, and it does not handle the OAuth
tokens of Claude, ChatGPT, GitHub or any other vendor's agent login. Each agent logs in by
itself, in its own config directory.

### The agents' terms of service

turno launches the agents' own, unmodified command line tools, and each one signs in with your
own account. turno never reads, copies, stores or forwards their login tokens and never routes
requests with them; features that would need to (for example a usage meter that calls a vendor
API with your login) are out of scope. Profiles and folder rules choose which of your own
accounts opens a folder. `fallback`, which chooses which of your accounts opens a folder while another
is marked exhausted, is off unless you set it, and it is not a way around a vendor's usage limits or
safeguards: each vendor's terms and usage policies apply to every account you use, and
following them is up to you.

### The gateway (`mcpd`)

- Listens on `127.0.0.1` only, never on a public interface, and only on `mcpd.port`. If
  another process holds that port, mcpd does not move: started by hand it stops and names the
  process; as a service it names it once in its log and tries again every 30 seconds, sending
  that process nothing. `turno doctor`, the status line (`mcpd port taken`) and the agents'
  `turno mcp headers` say which process holds it.
- Requires a bearer token on every request. Each profile has its own token, and the token
  decides the profile, so which servers (`profiles`) and tools (`tools` allow and deny) a
  session reaches. The master token opens only mcpd's own endpoints (`/status`, `/refresh`,
  `POST /login/<server>`, `POST /logout/<server>`) and is refused for MCP sessions. `turno mcp token rotate` replaces
  it and so invalidates every profile token. mcpd does not pass any token it receives on to
  the MCP servers behind it (each server gets its own secrets from the secret store).
- Rejects any request that carries an `Origin` header or a `Host` other than `127.0.0.1`,
  `localhost` or `[::1]`, so it refuses requests from web pages (cross-site requests and DNS
  rebinding), and request bodies over `mcpd.max_request_body` (32 MiB by default).
- Before turno sends mcpd a token (`turno doctor`, `turno status`, `turno mcp daemon status`,
  `refresh`, `logout`, `call`, `turno browser do`), it checks that the process on the port runs
  as your user and answers a challenge (`GET /hello` with a random nonce, answered with an HMAC
  under the master token) that only your mcpd can answer, on the same connection that then
  carries the token; otherwise it sends nothing and says which process holds the port.
- Agents get their profile token from that same check. Claude Code (`headersHelper`) and Codex
  (`http_headers_helper`) run `turno mcp headers <profile>` for each gateway server they connect
  to, through the `turno-mcp-headers` script in turno's bin folder. It prints the token and the
  session headers only once the process on the port has proved it is your mcpd; otherwise it
  prints nothing, says why on stderr and exits 5. The token is not in those agents' config
  files. The launchers of Copilot CLI and Cursor CLI, which have no such helper, run the same
  check when they start and export `TURNO_MCPD_TOKEN` only when it passes, and say why once
  when it does not.
- When the check fails the agent gets no token. Claude Code, Copilot CLI and Cursor CLI may
  still connect without it, so a process that is not mcpd can answer as the gateway's servers;
  `turno doctor` and the status line (`mcpd port taken`) show it. Codex does not connect. The
  check runs when the agent connects (Codex keeps the headers for the connection, Copilot and
  Cursor the token for the session), so a process that takes the port later, after mcpd
  stopped, is not caught until the next connection or launch. Agents set up by hand from
  `turno mcp config` connect to the port with no check.
- Refuses connections from other users' processes, before reading any token, when the system
  reports which user a connection comes from: `/proc/net/tcp` on Linux (a connection it does not
  list is refused); `netstat` and `ps` on macOS, or `lsof` for your own processes when `netstat`
  does not list the connection. Connections from root (uid 0) are let in. A connection whose user
  cannot be told is let in and logged. mcpd tests this with a connection to itself when it
  starts; when the test fails (or on systems without user ids) it relies on the tokens alone, and
  `turno doctor` and `turno mcp daemon status --json` (`peerCheck`) show which way it runs.
- A session id is bound to the profile and server that opened it: after a restart, only the
  same profile can resume a session under its old id.
- Runs MCP servers as your user, with the commands you put in `mcp.toml`. A server you add is
  code you trust; the gateway does not sandbox it.
- Is the OAuth client of `auth = "oauth"` remote servers: it logs in once per account with
  PKCE, refuses authorization servers without S256 and answers whose issuer or state does not
  match, and never presents a token to another server.
- Folder server sets (`mcp`, `mcp_deny` in `config.toml`) hide servers from sessions in a
  folder; they are a convenience, not a boundary: a session whose folder mcpd cannot learn
  sees every server.

### The accounts bridge

A delegated task runs headless in the profile that owns the account. A read gets only the
account's `read_tools`, and Claude Code refuses every other tool. An account without
`read_tools`, and by default every call to a mail or messaging account, asks for your
confirmation in the client, as writes do. The run loads no settings files, starts in turno's
own empty folder with a minimal environment, and gets only the account's MCP servers when
they go through the gateway. Every call, with the decision (policy, confirmation, allowed
tools), is written to the audit log (`turno identity log`). Details:
[docs/accounts.md](docs/accounts.md).

### The browser package

`turno-browser-mcp` serves over stdio, through mcpd. It refuses `--port` or `--host` together with
`--identity`, which would serve a signed-in browser over HTTP, unless you pass
`--allow-http-identity`; it then listens on 127.0.0.1 only.

### The credential vault

`turno browser vault add <identity> <site>` stores a username, a password and optionally a
TOTP secret and extra fields (a PIN, an account code: `--field <name>`; a profile to choose:
`--field <name>:choice`) for one site of one browser
identity, and the `browser_login` tool fills them into
that site's sign-in form. The
values come from a prompt (hidden for the password and the TOTP secret) or stdin, go straight
to the secret store, and are read back only inside `turno-browser-mcp`. None is ever a command
argument, which any user of the machine can read in the process list; the old `--username
<name>` still works for scripts, with a warning. The model names the site; it never sends or
receives a value.

What it guards against:

- **Leaking into the conversation.** The server reads the identity's vault as it starts, and
  again when `vault add` or `vault rm` change it, and each username, password, extra field and
  passkey key joins a redactor that every result and error of that server passes through, before
  any call returns. So a snapshot of the filled form, a page that shows the username of a
  session kept from before, a network request body, a console message or an error shows
  `[vault: <site> ...]` instead. It matches a value of up to 64 characters (fewer when most are
  symbols) character by character, and each character other than a letter or a digit in any of
  its forms, mixed as a browser or a server mixes them: as typed, percent-escaped in either case
  and encoded twice, `+` for a space, JSON and `util.inspect` escapes (nested in a second JSON
  string too) and HTML entities (named, decimal, hex). So a value a site repeats in its own
  address under a parameter named for something else (`?ref=...`) shows the mark there too, also
  when the page writes it unencoded and the browser escapes only some of its characters. A
  password, a secret extra field, a passkey key or a one-time code is hidden anywhere, inside
  other text too; a username or a `choice` field only where it stands as a whole word, in any
  case, so the username `admin` does not break "administrator"; an escape right before it (`%2F`
  in `?next=%2Fusers%2Fadmin`, `\n` in a JSON string) counts as a boundary. A value shorter than
  4 characters is never hidden, so `vault add` refuses a shorter secret field. One-time codes
  stay redacted for 10 minutes. When the secret store cannot be read (a locked keychain, a
  failing helper), the server says so on stderr and in a `Vault` note on every result until a
  later read succeeds, since those results may show a value.
- **Leaking into files.** The same redactor covers what the server writes: the snapshots,
  console logs and saved bodies in `.playwright-mcp`, flows, and its stderr (the background
  server's `server.log`), a fatal error that ends the server included. Screenshots, PDFs, videos
  and traces are images or archives it cannot redact; `browser_login` refuses to run while a
  trace, video or session log is recorded. Files written before the server knew a value (by an
  older version, or before the site was added to the vault) are cleaned with
  `turno browser scrub <identity>`, which replaces the values in the identity's state folder and
  flows, and in any folder given with `--dir`.
- **Being spent on the wrong site.** Each site is stored with the origins given by `--url`
  (https only; http only on localhost). `browser_login` refuses unless the current page is on
  one of them, and fills only frames of those origins, so a page that tricks the model into
  calling it gets nothing.
- **Being read back by script.** On a page `browser_login` filled, `browser_evaluate` and
  `browser_run_code_unsafe` are refused until the page navigates; `browser_run_code_unsafe`,
  which runs code in the server process, is refused for any identity that has vault
  credentials. A password goes only into `<input type="password">`, a username and a code only
  into text inputs, also when the model names the field.
- **Password fields typed by anyone.** The value of a password or one-time code field (by
  type, `autocomplete` or a name like `otp`) is masked as `[sensitive field]` in every page
  snapshot, also in the snapshot files written to the workspace, and joins the redactor,
  whoever typed it. The agent's `browser_type`, `browser_fill_form` and key presses into such
  a field are refused; the person types it, or `browser_login` fills it from the vault.
- **Credentials in network output.** `browser_network_requests` and `browser_network_request`
  show `[redacted]` for `Authorization`, `Proxy-Authorization`, `Cookie` and `Set-Cookie`
  values and for query, form and JSON fields named like a token, code, session, key, secret
  or password, in their results and in the files they save.
- **Session cookies and stored tokens.** The storage tools (cookies, localStorage,
  sessionStorage, the storage state file) are listed by default. After every browser call the
  server reads the browser's cookies and the current page's web storage. A value is masked when
  its cookie is HttpOnly, its name reads like a credential (`session`, `sid`, `token`, `auth`,
  `csrf`, `login`), or it holds a random-looking run of 64 bits or more: it reads `[masked]` in
  the storage tools and, when it looks random, in every other result and written file too
  (`document.cookie` through `browser_evaluate`, a response body, a console message, a
  snapshot, the act model's prompt). Names, domains, paths, expiry and flags stay. A mask the
  agent writes back keeps the value it stands for, in the same cookie or item only.
- **Being recorded.** `browser_login` refuses to run while the server saves traces, sessions
  or video (Playwright's own `--save-*` options), or has the devtools capability. An identity's
  own recordings stop around it (see below).
- **Being submitted without a visible step, when you want one.** By default the tool fills
  and then submits the form (Enter in the last filled field), and its result says it did.
  `turno browser vault submit <identity> confirm` makes it only fill, so the model clicks the
  sign-in button as a separate tool call; an identity policy with `"autoSubmit": false` does
  the same, wins over the vault's setting and refuses `vault submit <identity> auto`.

What it does not guard against:

- A screenshot shows what the page shows, usually the username (passwords are masked by the
  page, not by turno).
- The page itself, once filled, can do anything with the values: that is the site you chose
  to sign into.
- Redaction matches text. A value the page transforms some other way (base64, hashing,
  splitting, or escaping its letters and digits, which no encoder does, as `&#97;`) before it
  reaches a result is not caught; it is a guard against accidents and an honest model, not
  against a model or a page set on extracting a secret. The mixed forms have limits too: a
  value that holds, as typed, the escape of another character (`%25`, `\\`, `&amp;`, `&#39;`)
  is caught as typed or encoded whole, not partly escaped. A value longer than 64 characters
  (or with no letter or digit), a masked cookie or storage value, and the value of a page's
  sensitive field (the site can fill those) are caught only in their whole-value forms: as typed,
  `encodeURIComponent` (escapes in either case, `+` for a space, and encoded twice), form
  encoding, a JSON string, `util.inspect`, and HTML-escaped as `&amp;`, `&lt;`, `&gt;`, `&quot;`
  and `&#39;`. In the per-character search, named HTML entities other than `&amp;`, `&lt;`,
  `&gt;`, `&quot;` and `&apos;` are not read; `util.inspect` cuts a string after 10,000
  characters, and a value cut there is not caught; and a `\` in an address path, which the
  browser turns into `/`, is a change, not an escape.
- Anything running as your user can ask the secret store for the items, as it can for every
  other secret turno keeps (see out of scope).
- A script (`browser_evaluate`, `browser_run_code_unsafe`) can transform a cookie or token
  before returning it, a screenshot shows what the page shows, and a trace the agent starts with
  the devtools capability saves the network traffic, cookie headers included, to the workspace.
  An identity policy can turn `storage`, `evaluate` and `run_code` off.

#### Passkeys

A vault site can hold passkeys (ECDSA P-256 keys, in the same secret store item), and
`browser_login` signs in with one through Chrome's virtual authenticator, a DevTools protocol
feature, on the current tab for one ceremony.

What it gains:

- **Phishing resistance.** Chrome signs only for the relying party ID a passkey was made for, so
  a page that leads the model elsewhere cannot use it, where a password filled on the wrong
  page is lost. No one-time code shows on screen either.
- **Scope.** The authenticator is added only to a tab on one of the site's origins that the
  policy allows, holds only the passkeys whose relying party covers that page, and answers one
  assertion: after it, Chrome stops simulating the user's presence, so a second request gets no
  answer. It is removed when the ceremony settles, when the tab starts to leave the site's
  origins (removal is the first thing asked of Chrome then, but the event arrives
  asynchronously, so it can come after the next page has started), when the tab closes, after
  60 seconds, and with the server (Chrome drops it when the DevTools session ends). On every
  other tab, and on that one afterwards, the person's own passkeys answer as before. One
  ceremony per identity and site runs at a time, so two tabs never present the same sign count.
- **Sign counts outside the secret store.** What a sign-in changes (the sign count, when a
  passkey was last used, the site revoking it, the user name it sends) is written to the vault
  index (mode 600, written to a temporary file and renamed), never to the secret store item, so
  a failed write cannot lose the password or the keys.

What it costs:

- **User verification without a person.** The authenticator tells the site the user was
  verified, as a fingerprint or a PIN would, with nobody there. Whoever controls the machine and
  its secret store signs in, as with a password and TOTP. A policy with
  `"passkey": { "userVerification": "person" }` turns the method off (`browser_login` signs in
  with the password), and `"disabled": ["passkey"]` removes it.
- **Key material in memory.** The private key is in the secret store, in the server's memory
  while it signs in, and in Chrome's memory during the ceremony only. It joins the redactor as a
  vault value, and `browser_login` refuses to run while traces, sessions or video are recorded,
  as for a password; a devtools trace, video or action recording cannot start while a ceremony
  runs. Playwright's protocol debug log (`DEBUG=pw:protocol` or `pw:channel`) would print it, so
  the passkey method is refused while `DEBUG` turns either on.
- **Frames of the tab.** Chrome applies a tab's authenticator to every frame inside it, not
  only to the site's origins. A frame of another site cannot use the stored passkeys (they are
  bound to their relying party). A frame on another host that the relying party ID covers (a
  sibling subdomain under it, outside the site's origins) can, when the page embeds it with
  `allow="publickey-credentials-get"`: until the first assertion, its request is answered with
  no person present, like the site's own. Only one assertion is answered per ceremony. While
  the ceremony lasts, any frame's own passkey request reaches the authenticator instead of the
  person, and a credential a page creates then is deleted at once.
- **Registration.** `browser_passkey_register` lets the agent add a passkey to an account it
  is signed in to: whoever drives the agent can then sign in with it from this machine, as with
  a password it already holds. Each passkey records its label (`turno <identity>@<machine>`),
  machine and date, and `vault passkey list` shows them, so the person can revoke one on the
  site; `"passkey": { "register": "person" }` limits registration to `vault passkey add`. While
  the authenticator registers, the page's request is narrowed to ES256, the only key Chrome can
  load back.
- **Imports.** `vault passkey import` reads an export once and keeps no copy: an unencrypted
  one, or Bitwarden's password-protected export, whose password comes from a hidden prompt or
  the first line of stdin, never a flag. The file holds private keys until the person deletes
  it, which the command reminds them to do.
- **Exports.** `vault passkey export` and `export --with-vault` are commands for a person: no
  MCP tool exports a passkey, and a policy with `"disabled": ["passkey"]` refuses both (the
  session export leaves the passkeys out). The Bitwarden export is password-protected
  (PBKDF2-SHA256, AES-256-CBC with HMAC-SHA256, as Bitwarden writes it), with the password
  asked twice on a terminal or read from stdin; KeePassXC's `.passkey` format has no encryption,
  so it needs `--plaintext` or a yes on the terminal. Files are written with mode 600 (Windows
  has no file modes) and never over an existing file, and the command prints only paths and
  labels. Both commands refuse to run when a coding agent's session variable is set, whatever
  `--password-stdin`, `--plaintext` or `TURNO_NO_INPUT` say, and the refusal names no flag. That
  is a guard against an agent that follows instructions, not a sandbox: a process that runs as
  you and clears those variables, or a terminal the agent drives, is not stopped by it. Whoever holds the file
  (and its password, for Bitwarden or a session export) can sign in with the passkeys in it.
  After an export both copies sign in, and some sites watch the sign count and may flag a clone
  when the two copies diverge, so exporting to move a passkey, then removing it from the vault,
  is better than keeping both.
- **What sites see.** The authenticator gives `none` attestation and a zero AAGUID, like many
  passkey providers; a site that requires attestation of a specific authenticator refuses it.
  The backup flags are false.

### Recordings and flows

Off by default. `browser_record` saves a flow (the agent's tool calls and the elements they
targeted) and identity.json `record` saves every session as a flow, a Playwright trace and a
screenshot per action. Flows are files of mode 600 under `~/.local/share/turno/browser/flows/`;
traces and screenshots are under the identity's state folder, capped in size.

- A flow keeps typed text as parameters. A sensitive parameter keeps no value: a password,
  one-time code or card field, a field named like `password`, `otp`, `pin` or `token`, a vault
  value typed by hand, or a name the agent marks sensitive. A file holding a value for one is
  refused on write and on read. A vault sign-in is kept as `browser_login` with the site name.
  At replay a sensitive value is given again, or read from the secret store as
  `keychain:<item>`; it then joins the redactor.
- With flows recorded, the identity keeps an action cache (`action-cache/<id>.json`, mode 600):
  the role, accessible name, label and landmark of each element an action worked on, by page and
  selector, never a value typed into it. Text the redactor knows (a vault value the page shows)
  is stored as its mark, and a locator that holds such a value is kept neither there nor in a
  flow.
- Before a vault fill, a value typed into a secret field, or a sensitive parameter at replay,
  the trace is stopped and saved; it starts again only after every page holding the value has
  navigated, and no screenshot is taken of such a page. Each saved trace is then searched for
  those values (also encoded) and deleted if one is found. There is no video.
- A trace holds what the pages showed, their network traffic and their cookies: treat the
  recordings folder like the profile itself. Traces and screenshots are not taken in attach
  mode (they could show your own tabs) or in read mode.

### Releases and how to verify them

Every package is built and published by CI (`.github/workflows/release.yml`), never from a
laptop, with npm trusted publishing: there is no long-lived npm token. One job runs the tests
and packs the tarballs; a separate job, in a protected environment that a maintainer approves,
attests and publishes those same tarballs without checking out the repository, installing
anything or using a cache, so no project or dependency code runs where the publishing
credential lives. The release jobs on Linux (the version pull request, tests and packing,
publishing, tagging, the upload of the standalone archives) can reach only the hosts on their
allow list (Harden-Runner in block mode). The job that builds the standalone turno-browser
executables runs on macOS, where Harden-Runner can only log connections, not block them: it
holds no write credential, checks the Node.js archives it embeds against a pinned SHA-256 and
installs packages against their lockfile integrity, and a separate Linux job with an allow list
attests and uploads its archives. The Node.js and pnpm that job runs with come from
actions/setup-node and pnpm/action-setup, pinned by commit SHA but not checked against a
checksum. `turno-cli` and `turno-browser` ship an `npm-shrinkwrap.json`, so
`npm install --global` from the registry and the Homebrew formula (`npm ci` in the package
folder) install the exact dependency tree that CI tested, and nothing in it runs an install
script. Installing a downloaded tarball (`npm install --global ./turno-cli-<version>.tgz`) does
not: npm then ignores the shrinkwrap and resolves the dependencies again. Each GitHub release
carries a CycloneDX SBOM. Details: [docs/RELEASING.md](docs/RELEASING.md).

To verify what you installed:

- On npmjs.com, each version shows its provenance: the commit and the workflow run that built
  it.
- `npm pack turno-cli@<version>`, then
  `gh attestation verify turno-cli-<version>.tgz --repo wimo-dev/turno`, checks that tarball
  against the build attestation of the release.
- `npm audit signatures` checks the registry signatures and provenance of every package in a
  project that installs a turno package as a dependency.

The first version of a new package is published by hand, because npm accepts a trusted
publisher only for a package that exists; that one version has no provenance.

### Checking your setup

`turno doctor --security` checks who can read or write turno's folders (`--fix` narrows them
to owner only), who holds the mcpd port, literal secrets left in `mcp.toml`, agent configs and
backups (it names where, never the value), MCP servers that do not run an exact version, the
age of the gateway token (and profile token files older than it), and the audit log's hash
chain.
`turno identity log --verify` checks the hash chain alone and exits 1 when it is broken.

### Out of scope

- Anything another process running as your user can do: it can read the token files, the
  browser profiles and the agent config dirs. turno does not defend against local malware.
- The behavior of the agents and the MCP servers themselves.
- How you use the browser on third-party sites: that is between you and each site's terms.
