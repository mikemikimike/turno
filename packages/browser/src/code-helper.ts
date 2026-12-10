import { accessSync, constants, existsSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { runHelper } from "turno-core/secrets";
import { VaultError } from "./vault.js";

/**
 * A one-time code helper: a program of the person's own that `browser_login` asks for the code a
 * site sends after the password (by email, by SMS, from an authenticator whose seed lives in a
 * server-side store), so a two-step sign-in can finish without a person. turno never reads a
 * mailbox or a phone itself; the helper does, in whatever way the person trusts.
 *
 * `TURNO_BROWSER_CODE_HELPER=command:<absolute path>` names it. `browser_login` runs it only when
 * the page has a one-time code field and the vault holds no TOTP secret for the site:
 *
 *   <helper> code <site>
 *
 * with the site key as its argument and, in its environment, `TURNO_BROWSER_IDENTITY` (the
 * identity), `TURNO_BROWSER_SITE` (the site key), `TURNO_BROWSER_ORIGIN` (the origin of the page
 * that asks) and `TURNO_BROWSER_SINCE` (an ISO time: a code sent before it is an old one; the
 * time this server last filled a sign-in of the site, or the call's own start). The helper
 * waits for the code itself, up to `CODE_HELPER_TIMEOUT_MS`, and prints it on stdout (one line).
 * Nothing on stdout means no code came; any exit status but 0 is a failure, reported with its exit
 * code only: none of the helper's output reaches the error, since it may hold the code. The code
 * joins the redactor like a TOTP code, so no result shows it.
 */

/** The variable that names the helper. */
export const CODE_HELPER_VAR = "TURNO_BROWSER_CODE_HELPER";

/** How long a helper may wait for a code: an email can take a minute to arrive. */
const CODE_HELPER_TIMEOUT_MS = 120_000;

/** What a code may look like: letters, digits and dashes, no spaces, at most 32 characters. */
const CODE = /^[A-Za-z0-9-]{3,32}$/;

/**
 * The helper `TURNO_BROWSER_CODE_HELPER` names, or undefined when it names none. A value that is
 * not `command:<absolute path of an executable file>` is an error, never ignored.
 */
export function codeHelper(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string | undefined {
  const value = env[CODE_HELPER_VAR]?.trim();
  if (!value) return undefined;
  if (!value.startsWith("command:"))
    throw new VaultError(`${CODE_HELPER_VAR} is "${value}": use command:<absolute path of a one-time code helper>`);
  const bin = value.slice("command:".length);
  if (!isAbsolute(bin))
    throw new VaultError(`${CODE_HELPER_VAR}=command:<path> needs the absolute path of the helper, not "${bin}"`);
  if (!existsSync(bin)) throw new VaultError(`${CODE_HELPER_VAR}: no one-time code helper at ${bin}`);
  if (statSync(bin).isDirectory()) throw new VaultError(`${CODE_HELPER_VAR}: ${bin} is a folder, not a helper`);
  if (platform !== "win32") {
    try {
      accessSync(bin, constants.X_OK);
    } catch {
      throw new VaultError(`${CODE_HELPER_VAR}: the helper ${bin} is not executable (chmod +x ${bin})`);
    }
  }
  return bin;
}

export interface CodeRequest {
  identity: string;
  site: string;
  origin: string;
  /** A code sent before this time is an old one. */
  since: Date;
}

/**
 * Asks the helper for a code: the code, or undefined when it printed nothing. A VaultError when
 * it fails or takes longer than `timeoutMs`; its process group (POSIX) or tree (Windows) is ended
 * then, so a script that started a mail client does not leave it running.
 */
export async function codeFromHelper(
  bin: string,
  request: CodeRequest,
  env: NodeJS.ProcessEnv,
  timeoutMs = CODE_HELPER_TIMEOUT_MS,
): Promise<string | undefined> {
  // The secret helper's runner: its own process group, ended with what it started at the timeout.
  const r = await runHelper(
    bin,
    ["code", request.site],
    {
      ...env,
      TURNO_BROWSER_IDENTITY: request.identity,
      TURNO_BROWSER_SITE: request.site,
      TURNO_BROWSER_ORIGIN: request.origin,
      TURNO_BROWSER_SINCE: request.since.toISOString(),
    },
    undefined,
    timeoutMs,
  );
  if (r.timedOut)
    throw new VaultError(`the one-time code helper gave no code within ${timeoutMs / 1000} s, so turno ended it`);
  // Its output never reaches the error, stderr included: a helper may echo the code it read.
  if (r.code !== 0)
    throw new VaultError(
      `the one-time code helper failed with exit code ${r.code}; its output is not shown, because it may hold the code. Run the helper by hand to see why.`,
    );
  const code = r.stdout.split(/\r?\n/)[0]!.trim();
  if (!code) return undefined;
  // Never in the error: a value that is not a code may still be a secret.
  if (!CODE.test(code))
    throw new VaultError(
      "the one-time code helper printed something that is not a code (3 to 32 letters, digits or dashes on the first line)",
    );
  return code;
}
