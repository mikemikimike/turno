import { describe, expect, it } from "vitest";
import { PAGE_SCRIPTS_VAR, pageScriptsOn } from "../src/page-script-tool.js";

/** The setting that lists browser_evaluate_page: off unless asked for, and a value it does not know is an error. */
describe("TURNO_BROWSER_PAGE_SCRIPTS", () => {
  it("is off when unset, empty or off", () => {
    for (const v of [undefined, "", "off", "0", "false", " OFF "])
      expect(pageScriptsOn({ [PAGE_SCRIPTS_VAR]: v })).toBe(false);
  });

  it("is on with on, 1 or true", () => {
    for (const v of ["on", "1", "true", " On "]) expect(pageScriptsOn({ [PAGE_SCRIPTS_VAR]: v })).toBe(true);
  });

  it("fails on any other value instead of guessing", () => {
    for (const v of ["yes", "main", "vault"])
      expect(() => pageScriptsOn({ [PAGE_SCRIPTS_VAR]: v })).toThrow(
        new RegExp(`${PAGE_SCRIPTS_VAR} must be on or off, not "${v}"`),
      );
  });
});
