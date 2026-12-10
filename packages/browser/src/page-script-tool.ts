import type { Locator, Page } from "patchright-core";
import type { TurnoTool } from "./tools.js";
import { type ToolSchema, upstream } from "./upstream.js";

/**
 * `browser_evaluate_page`: a function run in the page's own JavaScript context. `browser_evaluate`
 * runs in an isolated context, which sees the DOM and none of the page's globals: a value a page
 * keeps in a variable, jQuery, the page's own functions (an ASP.NET `__doPostBack`) read
 * `undefined` there. This tool sees them.
 *
 * Listed only when the server's environment has `TURNO_BROWSER_PAGE_SCRIPTS=on`, and never for an
 * identity whose policy turns `evaluate` off. What keeps for it what keeps for browser_evaluate:
 * the host refuses it on a page that holds values browser_login filled (`SCRIPT_TOOLS`), and its
 * result leaves through the redactor, with the cookies and web storage read again after the call,
 * so a session value the function read or set reads `[masked]`.
 *
 * What differs is the page: the function runs where the page's scripts run, so the page can see
 * it run and change what it calls (a global the page replaced answers what the page wants).
 */

export const PAGE_SCRIPTS_VAR = "TURNO_BROWSER_PAGE_SCRIPTS";

/** `TURNO_BROWSER_PAGE_SCRIPTS`: on (on, 1, true) or off (unset, empty, off, 0, false); anything else fails. */
export function pageScriptsOn(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[PAGE_SCRIPTS_VAR];
  const v = raw?.trim().toLowerCase() ?? "";
  if (v === "" || v === "off" || v === "0" || v === "false") return false;
  if (v === "on" || v === "1" || v === "true") return true;
  throw new Error(`${PAGE_SCRIPTS_VAR} must be on or off, not "${raw}"`);
}

/** How long the target element may take to appear, as for upstream's actions. */
const TARGET_MS = 5_000;

const REF = /^(f\d+)?e\d+$/;

function schema(): ToolSchema {
  const z = upstream().utils.z;
  return {
    name: "browser_evaluate_page",
    title: "Evaluate JavaScript in the page's own context",
    description: [
      "Run a JavaScript function in the page's own context, where the page's globals are: its variables, jQuery, its own functions.",
      "browser_evaluate runs isolated from them and sees only the DOM; use this tool when a value lives in a page variable or when the page's own function must run (a post-back).",
      "The page can see this function run and can change what it calls, so prefer browser_evaluate when the DOM is enough.",
      "Refused on a page that holds values browser_login filled.",
    ].join(" "),
    inputSchema: z.object({
      function: z.string().describe("() => { /* code */ } or (element) => { /* code */ } when target is given"),
      target: z
        .string()
        .optional()
        .describe("Exact target element reference from the page snapshot, or a unique element selector"),
      element: z.string().optional().describe("Human-readable element description, for the record"),
    }),
    type: "action",
  };
}

/** What the function returned (awaited), as upstream's browser_evaluate reports it. */
interface Evaluated {
  result: unknown;
}

/** Runs `source` in the main world of the page, or of the target's frame with the element as its argument. */
async function evaluate(page: Page, source: string, locator: Locator | undefined): Promise<Evaluated> {
  // The source is compiled in the page by `eval`, as upstream's browser_evaluate does: a call
  // through the DevTools protocol runs it under a CSP without `unsafe-eval` too.
  if (locator)
    return await locator.evaluate(
      async (element, expr) => {
        // biome-ignore lint/security/noGlobalEval: runs in the page, not here; the string is the agent's function, the tool's whole point.
        const value = (0, eval)(`(${expr})`) as unknown;
        return { result: await (typeof value === "function" ? (value as (e: Element) => unknown)(element) : value) };
      },
      source,
      { timeout: TARGET_MS },
      false,
    );
  return await page.evaluate(
    async (expr) => {
      // biome-ignore lint/security/noGlobalEval: runs in the page, not here; the string is the agent's function, the tool's whole point.
      const value = (0, eval)(`(${expr})`) as unknown;
      return { result: await (typeof value === "function" ? (value as () => unknown)() : value) };
    },
    source,
    undefined,
    false,
  );
}

function failure(text: string) {
  return { content: [{ type: "text" as const, text: `### Error\n${text}` }], isError: true };
}

/** The tool. Its schema is built on first use, so importing the registry does not load the bundle. */
export function pageScriptTool(): TurnoTool {
  let built: ToolSchema | undefined;
  return {
    get schema() {
      built ??= schema();
      return built;
    },
    async handle(ctx, params) {
      const page = ctx.stock?.currentPage();
      if (!page) return failure("There is no page to run the function in. Open one with browser_navigate.");
      const source = String(params.function);
      const target = typeof params.target === "string" ? params.target.trim() : "";
      const locator = target ? page.locator(REF.test(target) ? `aria-ref=${target}` : target) : undefined;
      let out: Evaluated;
      try {
        out = await evaluate(page, source, locator);
      } catch (error) {
        const message = (error as Error).message ?? String(error);
        if (locator && /Timeout \d+ms exceeded/.test(message))
          return failure(
            `No element matches ${target} on the page now (waited ${TARGET_MS / 1000} s). Take a snapshot for the current refs.`,
          );
        return failure(message);
      }
      const text = JSON.stringify(out.result, null, 2) ?? "undefined";
      return { content: [{ type: "text", text: `### Result\n${text}` }] };
    },
  };
}
