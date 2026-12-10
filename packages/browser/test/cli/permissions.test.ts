import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BrowserFunctions } from "../../src/api.js";
import { type Sandbox, sandbox } from "../helpers/sandbox.js";
import { cli, fakeIo, real } from "./helpers.js";

/** --permissions on the command line: set merges name=state pairs, show lists them. */

let sb: Sandbox;
let api: BrowserFunctions;
beforeEach(async () => {
  sb = sandbox();
  api = await real();
});
afterEach(() => sb.cleanup());

async function run(cmd: string, args: string[], code = 0) {
  const io = fakeIo(sb.env);
  expect(await cli(api).run(cmd, args, io)).toBe(code);
  return [...io.lines, ...io.errors].join("\n");
}

describe("permissions on the command line", () => {
  it("sets, merges, shows and removes an identity's permissions", async () => {
    api.addIdentity("app", sb.env);
    await run("set", ["app", "--permissions", "notifications=deny,geolocation=grant@https://maps.example"]);
    let shown = JSON.parse(await run("show", ["app", "--json"]));
    expect(shown.settings).toMatchObject({
      version: 15,
      permissions: { notifications: "deny", geolocation: { grant: ["https://maps.example"] } },
    });
    expect(await run("show", ["app"])).toMatch(
      /permissions +notifications deny, geolocation grant to https:\/\/maps.example; every other one as the profile has it/,
    );

    await run("set", ["app", "--permissions", "geolocation=default,clipboard=ask"]);
    shown = JSON.parse(await run("show", ["app", "--json"]));
    expect(shown.settings.permissions).toEqual({ notifications: "deny", clipboard: "ask" });

    // A bad name or state is a usage error (exit 2) that names the flag.
    const bad = (value: string) => cli(api).run("set", ["app", "--permissions", value], fakeIo(sb.env));
    await expect(bad("camera=allow")).rejects.toThrow(
      '--permissions: camera must be grant@<site>, deny, ask or default, not "allow"',
    );
    await expect(bad("usb=deny")).rejects.toThrow("--permissions: usb is not a permission turno sets");

    await run("set", ["app", "--permissions", "default"]);
    shown = JSON.parse(await run("show", ["app", "--json"]));
    expect(shown.settings.permissions).toBeUndefined();
  });
});
