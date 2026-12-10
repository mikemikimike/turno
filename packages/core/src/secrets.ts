import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { findOnPath } from "./paths.js";

/**
 * The secret store of this machine: the macOS Keychain through `security`, the Linux Secret
 * Service through libsecret's `secret-tool`, and on Windows files encrypted with DPAPI for the
 * current user, shared by turno-cli (the `keychain:<name>` references of mcp.toml) and
 * turno-browser. Where none of them fits (a server, a container), `TURNO_SECRET_STORE` names a
 * secret helper instead, a program of the person's own (`commandStore`). Values travel on stdin,
 * never in a process argv, and this module never writes them to a file or a log in the clear.
 */

export class SecretError extends Error {
  constructor(ref: string, why: string) {
    super(ref ? `cannot resolve ${ref}: ${why}` : why);
    this.name = "SecretError";
  }
}

/** An item that exists but cannot be read back whole (Keychain parts missing or not matching). */
export class DamagedSecretError extends SecretError {
  constructor(ref: string, why: string) {
    super(ref, why);
    this.name = "DamagedSecretError";
  }
}

/** The one-line error when the machine has no secret store turno can use. */
export const NO_SECRET_STORE =
  "no secret store found: turno uses the macOS Keychain (security), libsecret (secret-tool, package libsecret-tools) or Windows DPAPI (Windows PowerShell); install one, set TURNO_SECRET_STORE=command:<path> to a secret helper, or use env:NAME references in mcp.toml";

/**
 * Where items live: the login Keychain on macOS, the Secret Service through libsecret's
 * `secret-tool` on Linux, one DPAPI-encrypted file per item on Windows. Every item belongs to
 * turno (Keychain account `turno`, libsecret attributes `service=turno account=<name>`, the
 * folder `%LOCALAPPDATA%\turno\secrets`); `name` is the item's own key.
 */
export interface SecretStore {
  readonly kind: "keychain" | "libsecret" | "dpapi" | "command";
  /** Human name for messages. */
  readonly label: string;
  /** Where the items are, for doctor (the DPAPI folder); absent when the label says it all. */
  readonly location?: string;
  /** The value, or undefined when there is no item. */
  get(service: string): Promise<string | undefined>;
  /** True when an item exists. Never reads the value into turno's output. */
  has(service: string): Promise<boolean>;
  /** Create or replace an item. The value never appears in any process argv. */
  set(service: string, value: string): Promise<void>;
  /** Delete an item; false when there was none. */
  remove(service: string): Promise<boolean>;
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  /** stdout as bytes (DPAPI output is binary). */
  bytes: Buffer;
}

/** Run a command with optional stdin; never rejects (a missing binary is code 127). */
function exec(
  cmd: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  input?: string | Buffer,
  timeout = 10_000,
): Promise<ExecResult> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { env, stdio: ["pipe", "pipe", "pipe"], timeout, windowsHide: true });
    } catch (err) {
      resolve({ code: 127, stdout: "", stderr: (err as Error).message, bytes: Buffer.alloc(0) });
      return;
    }
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (c: Buffer) => out.push(c));
    child.stderr.on("data", (c: Buffer) => err.push(c));
    let done = false;
    const finish = (r: ExecResult) => {
      if (done) return;
      done = true;
      resolve(r);
    };
    child.on("error", (e: NodeJS.ErrnoException) =>
      finish({ code: e.code === "ENOENT" ? 127 : 1, stdout: "", stderr: e.message, bytes: Buffer.alloc(0) }),
    );
    child.on("close", (code) => {
      const bytes = Buffer.concat(out);
      finish({
        code: code ?? 1,
        stdout: bytes.toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
        bytes,
      });
    });
    child.stdin.on("error", () => {
      /* the process exited before reading; its exit code tells */
    });
    child.stdin.end(input ?? "");
  });
}

function firstLine(text: string): string {
  return text.trim().split("\n")[0] ?? "";
}

/** Service names travel as arguments and in `security -i` lines: keep them to one plain line. */
function checkService(service: string): void {
  if (!service || /[\0\r\n]/.test(service)) throw new SecretError("", `invalid secret name ${JSON.stringify(service)}`);
}

/** Quote one word for a `security -i` command line (double quotes, backslash escapes). */
export function securityQuote(word: string): string {
  return `"${word.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
}

/**
 * The longest line, newline included, turno sends to `security -i`. `security` reads each
 * command into a fixed 4096-byte buffer, so a longer line would not reach it whole; this leaves
 * a margin below that.
 */
export const SECURITY_LINE_MAX = 4000;

/** The largest value the Keychain store takes, in UTF-8 bytes. */
export const KEYCHAIN_VALUE_MAX = 64 * 1024;

function addLine(service: string, value: string): string {
  checkService(service);
  return `add-generic-password -U -a "turno" -s ${securityQuote(service)} -w ${securityQuote(value)} -T /usr/bin/security\n`;
}

const fits = (line: string) => Buffer.byteLength(line, "utf8") <= SECURITY_LINE_MAX;

function checkValue(value: string): void {
  if (/[\0\r\n]/.test(value))
    throw new SecretError("", "the value has a line break or NUL byte; the Keychain store reads one line");
}

/** The line `security -i` reads on stdin to store an item; exported for tests. */
export function keychainAddLine(service: string, value: string): string {
  checkValue(value);
  const line = addLine(service, value);
  if (!fits(line))
    throw new SecretError("", `the Keychain command for ${service} is longer than security reads in one line`);
  return line;
}

/**
 * The value of an item whose value is kept in part items: this prefix, then
 * `<id>:<count>:<sha256 of the value>`. A value that itself starts with it is stored in parts too,
 * so reading never mistakes one for the other.
 */
const PARTS_PREFIX = "turno-parts:1:";
const PARTS_HEAD = /^turno-parts:1:([0-9a-f]{12}):([1-9][0-9]{0,3}):([0-9a-f]{64})$/;

/** The most parts a value can take: KEYCHAIN_VALUE_MAX in base64, in the smallest parts keychainWrites makes. */
export const KEYCHAIN_PARTS_MAX = Math.ceil((KEYCHAIN_VALUE_MAX * 4) / 3 / 256);

interface PartsHead {
  id: string;
  count: number;
  sha: string;
}

/** The head of a value kept in parts, or undefined when `raw` is not one turno could have written. */
function partsHead(raw: string | undefined): PartsHead | undefined {
  const m = PARTS_HEAD.exec(raw ?? "");
  if (!m || Number(m[2]) > KEYCHAIN_PARTS_MAX) return undefined;
  return { id: m[1]!, count: Number(m[2]), sha: m[3]! };
}

/**
 * Only printable ASCII goes into an item as is: `find-generic-password -w` prints a value with
 * any other byte (a tab, a non-ASCII character) in hex, so such a value is kept in parts, as
 * base64, like a long one.
 */
const PLAIN = /^[\x20-\x7e]*$/;

/** The item that holds part `n` (from 1) of a value stored under `id`. */
export function keychainPartService(service: string, id: string, n: number): string {
  return `${service}#part:${id}:${n}`;
}

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/** One `security -i` line and the item it writes. */
export interface KeychainWrite {
  item: string;
  line: string;
}

/**
 * The writes that store `value` under `service`, in order. A value of printable ASCII whose line
 * fits is one line, as always. Any other goes as base64 into part items named by keychainPartService (`id` is
 * 12 hex digits), each line within SECURITY_LINE_MAX, and the item itself comes last, holding
 * the parts' id, count and the SHA-256 of the value. Exported for tests.
 */
export function keychainWrites(service: string, value: string, id: string): KeychainWrite[] {
  checkValue(value);
  const whole = addLine(service, value);
  if (fits(whole) && PLAIN.test(value) && !value.startsWith(PARTS_PREFIX)) return [{ item: service, line: whole }];
  const bytes = Buffer.from(value, "utf8");
  if (bytes.length > KEYCHAIN_VALUE_MAX)
    throw new SecretError(
      "",
      `the value of ${service} is over ${KEYCHAIN_VALUE_MAX / 1024} KiB, more than the Keychain store takes`,
    );
  // The room a part line leaves for its base64, with the longest part name a value can need.
  const room = SECURITY_LINE_MAX - Buffer.byteLength(addLine(keychainPartService(service, id, 99_999), ""));
  const size = Math.floor(room / 4) * 4;
  if (size < 256) throw new SecretError("", `the secret name ${service} is too long for the Keychain store`);
  const data = bytes.toString("base64");
  const writes: KeychainWrite[] = [];
  for (let at = 0; at < data.length; at += size) {
    const item = keychainPartService(service, id, writes.length + 1);
    writes.push({ item, line: keychainAddLine(item, data.slice(at, at + size)) });
  }
  writes.push({
    item: service,
    line: keychainAddLine(service, `${PARTS_PREFIX}${id}:${writes.length}:${sha256(bytes)}`),
  });
  return writes;
}

/** Exit code of `security` when the item does not exist (errSecItemNotFound). */
const KEYCHAIN_NOT_FOUND = 44;

function keychainStore(bin: string, env: NodeJS.ProcessEnv): SecretStore {
  /** The item's value as stored: a value, or the head of a value kept in parts. */
  const read = async (service: string): Promise<string | undefined> => {
    const r = await exec(bin, ["find-generic-password", "-s", service, "-w"], env);
    if (r.code === 0) return r.stdout.replace(/\n$/, "");
    if (r.code === KEYCHAIN_NOT_FOUND) return undefined;
    throw new SecretError(`keychain:${service}`, firstLine(r.stderr) || `security exited with ${r.code}`);
  };
  const del = (service: string) => exec(bin, ["delete-generic-password", "-s", service], env);
  /** The part items of the item's current value; none when it has none or cannot be read. */
  const partsOf = async (service: string): Promise<string[]> => {
    const head = partsHead(await read(service).catch(() => undefined));
    if (!head) return [];
    return Array.from({ length: head.count }, (_, i) => keychainPartService(service, head.id, i + 1));
  };
  /** The value kept in parts, or undefined when a part is missing or does not match the head. */
  const assemble = async (service: string, head: PartsHead): Promise<string | undefined> => {
    const chunks: string[] = [];
    for (let n = 1; n <= head.count; n++) {
      const chunk = await read(keychainPartService(service, head.id, n));
      if (chunk === undefined) return undefined;
      chunks.push(chunk);
    }
    const bytes = Buffer.from(chunks.join(""), "base64");
    return sha256(bytes) === head.sha ? bytes.toString("utf8") : undefined;
  };
  return {
    kind: "keychain",
    label: "Keychain",
    async get(service) {
      checkService(service);
      // A second try covers a write that replaced the parts between reading the head and them.
      for (let attempt = 0; attempt < 2; attempt++) {
        const raw = await read(service);
        if (raw === undefined || !raw.startsWith(PARTS_PREFIX)) return raw;
        const head = partsHead(raw);
        const value = head ? await assemble(service, head) : undefined;
        if (value !== undefined) return value;
      }
      throw new DamagedSecretError(
        `keychain:${service}`,
        "its Keychain items are damaged or incomplete; store it again",
      );
    },
    async has(service) {
      checkService(service);
      // Without -w this reads the item's attributes, never its value.
      return (await exec(bin, ["find-generic-password", "-s", service], env)).code === 0;
    },
    async set(service, value) {
      checkService(service);
      const writes = keychainWrites(service, value, randomBytes(6).toString("hex"));
      const previous = await partsOf(service);
      // `security -i` reads commands from stdin, so the value never shows in `ps`. One process
      // per line, so each exit code is that line's own. The output is not echoed back: an error
      // line could quote the command. Parts come first and the item last, so a reader sees the
      // old value or the new one; the parts of a write that failed are removed.
      const written: string[] = [];
      for (const w of writes) {
        const r = await exec(bin, ["-i"], env, w.line, 60_000);
        if (r.code !== 0) {
          for (const part of written) await del(part);
          throw new SecretError("", `the Keychain did not store ${service} (security exited with ${r.code})`);
        }
        if (w.item !== service) written.push(w.item);
      }
      for (const part of previous) await del(part);
    },
    async remove(service) {
      checkService(service);
      const parts = await partsOf(service);
      const r = await del(service);
      if (r.code === KEYCHAIN_NOT_FOUND) return false;
      if (r.code !== 0)
        throw new SecretError("", `the Keychain did not delete ${service}: ${firstLine(r.stderr) || `exit ${r.code}`}`);
      for (const part of parts) await del(part);
      return true;
    },
  };
}

/** libsecret attributes of an item: service=turno, account=<name>. */
function attrs(service: string): string[] {
  return ["service", "turno", "account", service];
}

function libsecretStore(bin: string, env: NodeJS.ProcessEnv): SecretStore {
  const lookup = (service: string) => exec(bin, ["lookup", ...attrs(service)], env);
  return {
    kind: "libsecret",
    label: "Secret Service",
    async get(service) {
      checkService(service);
      const r = await lookup(service);
      if (r.code === 0) return r.stdout.replace(/\n$/, "");
      if (!r.stderr.trim()) return undefined; // not found: exit 1, nothing on stderr
      throw new SecretError(`keychain:${service}`, firstLine(r.stderr));
    },
    async has(service) {
      checkService(service);
      return (await lookup(service)).code === 0;
    },
    async set(service, value) {
      checkService(service);
      // secret-tool reads the value from stdin when stdin is not a terminal.
      const r = await exec(bin, ["store", `--label=turno: ${service}`, ...attrs(service)], env, value, 60_000);
      if (r.code !== 0)
        throw new SecretError("", `secret-tool did not store ${service}: ${firstLine(r.stderr) || `exit ${r.code}`}`);
    },
    async remove(service) {
      checkService(service);
      if (!(await this.has(service))) return false;
      const r = await exec(bin, ["clear", ...attrs(service)], env);
      if (r.code !== 0)
        throw new SecretError("", `secret-tool did not delete ${service}: ${firstLine(r.stderr) || `exit ${r.code}`}`);
      return true;
    },
  };
}

// Windows -------------------------------------------------------------------------------------
//
// Each item is a file in %LOCALAPPDATA%\turno\secrets whose value is encrypted with DPAPI for
// the current user (ProtectedData, CurrentUser scope): only this Windows user on this machine
// can decrypt it, with no admin rights and no native addon. Windows Credential Manager was the
// other option; it caps a generic credential at 2560 bytes (CRED_MAX_CREDENTIAL_BLOB_SIZE), which
// an OAuth record or a value from `secret set` can pass, it has no credential set in a network
// logon (SSH), and every lookup there costs a PowerShell start, where `has` and `remove` here
// only touch the file. Windows PowerShell 5.1 does the encryption: it ships with every Windows
// 10 and 11, starts faster than pwsh, and is run from its fixed path, never from PATH.

/** Windows PowerShell 5.1, which every supported Windows has at this path. */
export function windowsPowerShell(env: NodeJS.ProcessEnv): string {
  const root = env.SystemRoot || env.SYSTEMROOT || env.windir || "C:\\Windows";
  return `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
}

/** The folder of the DPAPI items: `%LOCALAPPDATA%\turno\secrets`. */
export function dpapiDir(env: NodeJS.ProcessEnv): string {
  const local = env.LOCALAPPDATA || join(env.USERPROFILE || env.HOME || homedir(), "AppData", "Local");
  return join(local, "turno", "secrets");
}

/** What PowerShell runs; `exit 3` means DPAPI itself refused (wrong user, machine or name, or damaged data). */
export type DpapiOp = "Protect" | "Unprotect";

/**
 * The PowerShell script for one DPAPI call. It reads its whole input from the raw stdin stream
 * (one base64 line with the item name, then the bytes), writes the result to the raw stdout
 * stream, and never passes the data to a cmdlet, so the value appears in no argument, no
 * transcript and no pipeline log. The item name is DPAPI's optional entropy: a file copied over
 * another item's file does not decrypt.
 */
export function dpapiScript(op: DpapiOp): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    "try {",
    `  ${loadAssembly("System.Security")}`,
    "  $ms = [IO.MemoryStream]::new()",
    "  [Console]::OpenStandardInput().CopyTo($ms)",
    "  $all = $ms.ToArray()",
    "  $nl = [Array]::IndexOf($all, [byte]10)",
    "  if ($nl -lt 0) { [Console]::Error.Write('turno: no item name on stdin'); exit 2 }",
    "  $name = [Convert]::FromBase64String([Text.Encoding]::ASCII.GetString($all, 0, $nl))",
    "  $entropy = [byte[]]([Text.Encoding]::UTF8.GetBytes('turno-secret:') + $name)",
    "  $data = [byte[]]::new($all.Length - $nl - 1)",
    "  [Array]::Copy($all, $nl + 1, $data, 0, $data.Length)",
    `  $out = [Security.Cryptography.ProtectedData]::${op}($data, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)`,
    "  $o = [Console]::OpenStandardOutput()",
    "  $o.Write($out, 0, $out.Length)",
    "  $o.Flush()",
    "  exit 0",
    "} catch {",
    "  $e = $_.Exception",
    "  while ($e.InnerException) { $e = $e.InnerException }",
    "  [Console]::Error.Write($e.GetType().Name + ': ' + $e.Message)",
    "  if ($e -is [Security.Cryptography.CryptographicException]) { exit 3 }",
    "  exit 1",
    "}",
  ].join("\n");
}

/** The argv of one DPAPI call: the script only, never the name or the value (those go on stdin). */
export function dpapiArgs(op: DpapiOp): string[] {
  return ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", dpapiScript(op)];
}

/** The stdin of one DPAPI call: the item name in base64 on the first line, then the bytes. */
export function dpapiInput(service: string, data: Buffer): Buffer {
  return Buffer.concat([Buffer.from(`${Buffer.from(service, "utf8").toString("base64")}\n`, "ascii"), data]);
}

/** Runs one DPAPI call: (operation, stdin) to the process result. Tests pass a stand-in. */
export type DpapiRunner = (op: DpapiOp, input: Buffer) => Promise<ExecResult>;

/**
 * The environment Windows PowerShell gets: the caller's, with SystemRoot, which it cannot start
 * without, even when the caller trimmed it (an agent hands its MCP servers a few variables).
 */
export function windowsPowerShellEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...env, SystemRoot: env.SystemRoot || env.SYSTEMROOT || process.env.SystemRoot || "C:\\Windows" };
}

/**
 * Loads a .NET Framework assembly by its full name. The scripts here call .NET only, never a
 * cmdlet such as Add-Type: with the trimmed environment an agent gives its servers, the first
 * cmdlet that PowerShell loads from a module takes 20 seconds (measured on windows-latest).
 */
export function loadAssembly(name: "System.Security" | "System.Management"): string {
  return `$null = [Reflection.Assembly]::Load('${name}, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a')`;
}

function powershellRunner(env: NodeJS.ProcessEnv): DpapiRunner {
  const bin = windowsPowerShell(env);
  const childEnv = windowsPowerShellEnv(env);
  return (op, input) => exec(bin, dpapiArgs(op), childEnv, input, 30_000);
}

/** One item on disk: the name in the clear (names are not secret: mcp.toml lists them) and the DPAPI blob. */
interface DpapiFile {
  v: 1;
  name: string;
  dpapi: string;
}

/** The file name of an item: the SHA-256 of its name, since names hold "/" and NTFS ignores case. */
export function dpapiFileName(service: string): string {
  return `${createHash("sha256").update(service, "utf8").digest("hex")}.json`;
}

/** Parse an item file; a SecretError when it is not one of ours or belongs to another name. */
export function parseDpapiFile(text: string, service: string): Buffer {
  let v: Partial<DpapiFile> | undefined;
  try {
    v = JSON.parse(text) as Partial<DpapiFile>;
  } catch {
    v = undefined;
  }
  if (!v || v.v !== 1 || typeof v.dpapi !== "string" || v.name !== service)
    throw new SecretError(`keychain:${service}`, "its file is damaged; store it again");
  return Buffer.from(v.dpapi, "base64");
}

/** The error for a failed DPAPI call; stderr carries an exception message, never the value. */
export function dpapiFailure(r: ExecResult, op: DpapiOp, service: string): SecretError {
  const ref = `keychain:${service}`;
  if (r.code === 127) return new SecretError(ref, `Windows PowerShell is not available: ${firstLine(r.stderr)}`);
  if (r.code === 3 && op === "Unprotect")
    return new SecretError(
      ref,
      "Windows could not decrypt it (DPAPI): it was stored by another Windows user or on another machine, or its file is damaged; store it again",
    );
  return new SecretError(
    ref,
    `DPAPI ${op === "Protect" ? "did not encrypt" : "did not decrypt"} it: ${firstLine(r.stderr) || `powershell exited with ${r.code}`}`,
  );
}

function fsError(err: unknown, service: string, file: string): SecretError {
  const code = (err as NodeJS.ErrnoException).code;
  const why = code === "EACCES" || code === "EPERM" ? "access denied" : (err as Error).message;
  return new SecretError(`keychain:${service}`, `${file}: ${why}`);
}

/** Rename over an existing file, retrying briefly while another process has it open (Windows). */
async function replaceFile(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt >= 5 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw err;
      await new Promise((r) => setTimeout(r, 50 * (attempt + 1)));
    }
  }
}

/** The DPAPI store over `dir`; `run` does the encryption (PowerShell, or a stand-in in tests). */
export function dpapiStore(dir: string, run: DpapiRunner): SecretStore {
  const fileOf = (service: string) => join(dir, dpapiFileName(service));
  return {
    kind: "dpapi",
    label: "Windows DPAPI store",
    location: dir,
    async get(service) {
      checkService(service);
      const file = fileOf(service);
      let text: string;
      try {
        text = readFileSync(file, "utf8");
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw fsError(err, service, file);
      }
      const r = await run("Unprotect", dpapiInput(service, parseDpapiFile(text, service)));
      if (r.code !== 0) throw dpapiFailure(r, "Unprotect", service);
      return r.bytes.toString("utf8");
    },
    async has(service) {
      checkService(service);
      const file = fileOf(service);
      try {
        return statSync(file).isFile();
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw fsError(err, service, file);
      }
    },
    async set(service, value) {
      checkService(service);
      const r = await run("Protect", dpapiInput(service, Buffer.from(value, "utf8")));
      if (r.code !== 0 || !r.bytes.length) throw dpapiFailure(r, "Protect", service);
      const file = fileOf(service);
      const body: DpapiFile = { v: 1, name: service, dpapi: r.bytes.toString("base64") };
      // Only the encrypted blob reaches the disk; a reader never sees a half-written file.
      const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        writeFileSync(tmp, `${JSON.stringify(body)}\n`, { mode: 0o600 });
        await replaceFile(tmp, file);
      } catch (err) {
        throw fsError(err, service, file);
      } finally {
        rmSync(tmp, { force: true });
      }
    },
    async remove(service) {
      checkService(service);
      const file = fileOf(service);
      try {
        rmSync(file);
        return true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw fsError(err, service, file);
      }
    },
  };
}

/** The `security` every macOS has, and the one turno's Keychain items trust (`-T`). */
const SYSTEM_SECURITY = "/usr/bin/security";

/**
 * The `security` the Keychain store runs: /usr/bin/security, never another one found on PATH.
 * Tests set TURNO_SECURITY_FROM_PATH=1 (in `env` or the process environment) to run the fake
 * `security` their PATH puts first; whoever sets it controls PATH too.
 */
export function keychainBinary(
  env: NodeJS.ProcessEnv,
  exists: (path: string) => boolean = existsSync,
): string | undefined {
  if (env.TURNO_SECURITY_FROM_PATH === "1" || process.env.TURNO_SECURITY_FROM_PATH === "1")
    return findOnPath("security", env);
  return exists(SYSTEM_SECURITY) ? SYSTEM_SECURITY : undefined;
}

// A secret helper ----------------------------------------------------------------------------
//
// A program of the person's own that keeps the items where they want them: a cloud secret
// manager's CLI, a password manager's, files on an encrypted volume. turno runs it with the
// operation and the item's name as its two arguments, never the value:
//
//   <helper> get <name>      the value on stdout (one trailing newline is dropped); nothing
//                            on stdout when there is no such item
//   <helper> set <name>      the value on stdin
//   <helper> remove <name>   delete it; no item is not an error
//
// Any exit status but 0 is a failure, and the first line of its stderr goes in the error. A
// helper that cannot write (a read-only secret manager role) fails `set` with its reason.

/** The variable that chooses the store: `system` (the default) or `command:<absolute path>`. */
const SECRET_STORE_VAR = "TURNO_SECRET_STORE";

/** How long a helper may take: a cloud CLI can be slow to start, but not forever. */
const HELPER_TIMEOUT_MS = 60_000;

/**
 * Runs the helper once. It starts in a process group of its own (POSIX), so a helper that is a
 * script ends with everything it started when its time is up: a child that keeps stdout open
 * would otherwise keep the call waiting after the script itself was killed. On Windows
 * `taskkill /T` ends the tree. The helper has no terminal to prompt on.
 */
export function runHelper(
  bin: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  input: string | undefined,
  timeoutMs: number,
): Promise<ExecResult & { timedOut: boolean }> {
  return new Promise((resolve) => {
    const posix = process.platform !== "win32";
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(bin, args, { env, stdio: ["pipe", "pipe", "pipe"], detached: posix, windowsHide: true });
    } catch (err) {
      resolve({ code: 127, stdout: "", stderr: (err as Error).message, bytes: Buffer.alloc(0), timedOut: false });
      return;
    }
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout!.on("data", (c: Buffer) => out.push(c));
    child.stderr!.on("data", (c: Buffer) => err.push(c));
    let done = false;
    const finish = (r: ExecResult, timedOut = false) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ...r, timedOut });
    };
    const timer = setTimeout(() => {
      const pid = child.pid;
      if (pid !== undefined) {
        if (posix) {
          try {
            process.kill(-pid, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
        } else
          spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on(
            "error",
            () => {},
          );
      }
      child.stdout!.destroy();
      child.stderr!.destroy();
      child.unref();
      finish({ code: 1, stdout: "", stderr: "", bytes: Buffer.alloc(0) }, true);
    }, timeoutMs);
    child.on("error", (e: NodeJS.ErrnoException) =>
      finish({ code: e.code === "ENOENT" ? 127 : 1, stdout: "", stderr: e.message, bytes: Buffer.alloc(0) }),
    );
    child.on("close", (code) => {
      const bytes = Buffer.concat(out);
      finish({ code: code ?? 1, stdout: bytes.toString("utf8"), stderr: Buffer.concat(err).toString("utf8"), bytes });
    });
    child.stdin!.on("error", () => {
      /* the helper exited before reading; its exit code tells */
    });
    child.stdin!.end(input ?? "");
  });
}

/**
 * A secret store kept by a helper program (the protocol above): what `TURNO_SECRET_STORE=command:`
 * gives, for a program that picks the helper itself. `timeoutMs` (default 60 s) bounds each call.
 */
export function secretHelperStore(
  bin: string,
  env: NodeJS.ProcessEnv,
  options: { timeoutMs?: number } = {},
): SecretStore {
  const timeoutMs = options.timeoutMs ?? HELPER_TIMEOUT_MS;
  const run = (op: "get" | "set" | "remove", service: string, input?: string) =>
    runHelper(bin, [op, service], env, input, timeoutMs);
  const why = (r: ExecResult & { timedOut: boolean }) =>
    r.timedOut ? `no answer within ${timeoutMs / 1000} s, so turno ended it` : firstLine(r.stderr) || `exit ${r.code}`;
  return {
    kind: "command",
    label: "secret helper",
    location: bin,
    async get(service) {
      checkService(service);
      const r = await run("get", service);
      if (r.code !== 0) throw new SecretError(`keychain:${service}`, `the secret helper failed (get): ${why(r)}`);
      const value = r.stdout.replace(/\r?\n$/, "");
      return value === "" ? undefined : value;
    },
    async has(service) {
      return (await this.get(service)) !== undefined;
    },
    async set(service, value) {
      checkService(service);
      const r = await run("set", service, value);
      if (r.code !== 0) throw new SecretError("", `the secret helper did not store ${service}: ${why(r)}`);
    },
    async remove(service) {
      checkService(service);
      if (!(await this.has(service))) return false;
      const r = await run("remove", service);
      if (r.code !== 0) throw new SecretError("", `the secret helper did not delete ${service}: ${why(r)}`);
      return true;
    },
  };
}

/** The store `TURNO_SECRET_STORE` names, undefined for the system's; a SecretError when it names none. */
function chosenStore(env: NodeJS.ProcessEnv): SecretStore | undefined {
  const value = env[SECRET_STORE_VAR]?.trim();
  if (!value || value === "system") return undefined;
  if (value.startsWith("command:")) {
    const bin = value.slice("command:".length);
    if (!isAbsolute(bin))
      throw new SecretError(
        "",
        `${SECRET_STORE_VAR}=command:<path> needs the absolute path of the helper, not "${bin}"`,
      );
    if (!existsSync(bin)) throw new SecretError("", `${SECRET_STORE_VAR}: no secret helper at ${bin}`);
    if (statSync(bin).isDirectory())
      throw new SecretError("", `${SECRET_STORE_VAR}: ${bin} is a folder, not a secret helper`);
    if (process.platform !== "win32") {
      try {
        accessSync(bin, constants.X_OK);
      } catch {
        throw new SecretError("", `${SECRET_STORE_VAR}: the secret helper ${bin} is not executable (chmod +x ${bin})`);
      }
    }
    return secretHelperStore(bin, env);
  }
  throw new SecretError(
    "",
    `${SECRET_STORE_VAR} is "${value}": use system, or command:<absolute path of a secret helper>`,
  );
}

/**
 * The secret store: the helper `TURNO_SECRET_STORE` names, else this machine's: /usr/bin/security
 * on macOS, DPAPI through Windows PowerShell on Windows, `secret-tool` elsewhere (found on the
 * PATH of `env`). Undefined when there is none (the caller prints NO_SECRET_STORE); a SecretError
 * when `TURNO_SECRET_STORE` names no store turno can use, never the system's in its place.
 */
export function secretStore(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): SecretStore | undefined {
  const chosen = chosenStore(env);
  if (chosen) return chosen;
  if (platform === "darwin") {
    const bin = keychainBinary(env);
    return bin ? keychainStore(bin, env) : undefined;
  }
  if (platform === "win32")
    return existsSync(windowsPowerShell(env)) ? dpapiStore(dpapiDir(env), powershellRunner(env)) : undefined;
  const bin = findOnPath("secret-tool", env);
  return bin ? libsecretStore(bin, env) : undefined;
}

/** What doctor shows for the store in use: which store, and for DPAPI where its files are. */
export function describeSecretStore(store: SecretStore): string {
  if (store.kind === "keychain") return "macOS Keychain (security)";
  if (store.kind === "libsecret") return "Secret Service (secret-tool)";
  if (store.kind === "command") return `secret helper ${store.location}`;
  return `Windows DPAPI, current user (files in ${store.location ?? dpapiDir(process.env)})`;
}

/** The store, or a SecretError with the one-line hint. */
export function requireSecretStore(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): SecretStore {
  const store = secretStore(env, platform);
  if (!store) throw new SecretError("", NO_SECRET_STORE);
  return store;
}
