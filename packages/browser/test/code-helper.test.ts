import { chmodSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CODE_HELPER_VAR, codeFromHelper, codeHelper } from "../src/code-helper.js";
import { alive, waitFor } from "./helpers/chrome.js";
import { type Sandbox, sandbox } from "./helpers/sandbox.js";

/** The one-time code helper `browser_login` asks for a code sent by email or SMS. */

let sb: Sandbox;
beforeEach(() => {
  sb = sandbox();
});
afterEach(() => sb.cleanup());

/** A helper script in the sandbox, executable. */
function helper(name: string, body: string): string {
  const path = join(sb.home, "bin", name);
  sb.write(`bin/${name}`, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

const request = { identity: "work", site: "mail", origin: "https://mail.example.com", since: new Date(0) };

describe.skipIf(process.platform === "win32")("one-time code helper", () => {
  it("is named by TURNO_BROWSER_CODE_HELPER=command:<absolute path of an executable>, else an error", () => {
    const bin = helper("codes", "echo 123456");
    expect(codeHelper({})).toBeUndefined();
    expect(codeHelper({ [CODE_HELPER_VAR]: `command:${bin}` })).toBe(bin);
    expect(() => codeHelper({ [CODE_HELPER_VAR]: bin })).toThrow(/use command:<absolute path/);
    expect(() => codeHelper({ [CODE_HELPER_VAR]: "command:bin/codes" })).toThrow(/needs the absolute path/);
    expect(() => codeHelper({ [CODE_HELPER_VAR]: `command:${bin}-gone` })).toThrow(/no one-time code helper at/);
    mkdirSync(join(sb.home, "dir"));
    expect(() => codeHelper({ [CODE_HELPER_VAR]: `command:${join(sb.home, "dir")}` })).toThrow(/is a folder/);
    chmodSync(bin, 0o644);
    expect(() => codeHelper({ [CODE_HELPER_VAR]: `command:${bin}` })).toThrow(/is not executable \(chmod \+x/);
  });

  it("runs `<helper> code <site>` with the request in its environment, and returns the first line", async () => {
    const seen = join(sb.home, "seen");
    const bin = helper(
      "codes",
      `echo "$1 $2 $TURNO_BROWSER_IDENTITY $TURNO_BROWSER_SITE $TURNO_BROWSER_ORIGIN $TURNO_BROWSER_SINCE" > "${seen}"\nprintf '  842-117  \\nignored\\n'`,
    );
    expect(await codeFromHelper(bin, request, sb.env)).toBe("842-117");
    expect(readFileSync(seen, "utf8").trim()).toBe(
      "code mail work mail https://mail.example.com 1970-01-01T00:00:00.000Z",
    );
  });

  it("returns nothing when no code came, and fails loudly otherwise, never with the output in the error", async () => {
    expect(await codeFromHelper(helper("none", "exit 0"), request, sb.env)).toBeUndefined();
    // What it wrote to stderr stays out of the error: a helper may echo the code it read there.
    const broken = await codeFromHelper(
      helper("broken", "echo 'code 482913 expired' >&2\nexit 3"),
      request,
      sb.env,
    ).catch((e: Error) => e);
    expect(String(broken)).toMatch(/the one-time code helper failed with exit code 3/);
    expect(String(broken)).not.toContain("482913");
    expect(String(broken)).not.toContain("expired");
    const leaky = helper("leaky", "echo 'my password is hunter2'");
    const error = await codeFromHelper(leaky, request, sb.env).catch((e: Error) => e);
    expect(String(error)).toMatch(/printed something that is not a code/);
    expect(String(error)).not.toContain("hunter2");
  });

  it("ends a helper that takes too long, with what it started", async () => {
    const pidFile = join(sb.home, "child.pid");
    const slow = helper("slow", `sleep 30 &\necho $! > "${pidFile}"\nwait`);
    const t0 = Date.now();
    await expect(codeFromHelper(slow, request, sb.env, 500)).rejects.toThrow(
      /gave no code within 0.5 s, so turno ended it/,
    );
    expect(Date.now() - t0).toBeLessThan(5_000);
    const child = Number(readFileSync(pidFile, "utf8"));
    expect(await waitFor(() => !alive(child), 5_000)).toBe(true);
  });
});
