import { AsyncLocalStorage } from "node:async_hooks";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { BrowserContext, Frame, Page } from "patchright-core";
import { FRAME_ANSWER_MS, boundSnapshots, frameName } from "./frame-answer.js";
import { type PressureLevel, type PressureProbe, memoryPressureProbe } from "turno-core/memory";
import type { SecretStore } from "turno-core/secrets";
import { CallToolRequestSchema, type CallToolResult, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { type ActFallback, type ActKey, actListed, resolveActFallback } from "./act-chain.js";
import type { Sampler } from "./act-model.js";
import { type SettleReport, installAdaptiveWait } from "./action-wait.js";
import { type FamilyDialogWait, installFamilyTitleRace } from "./tab-titles.js";
import {
  type OpenDialog,
  WITHHELD_DIALOG_MESSAGE,
  UNWATCHED_TOOLS,
  callTimeoutMs,
  scriptTimeoutMs,
  stuckMessage,
  watchCall,
} from "./call-watchdog.js";
import { AttachTabs, type Download, downloadsNote } from "./attach-tabs.js";
import { captchaKeyOf, captchaSourceLabel, resolveCaptchaSource } from "./captcha.js";
import { refuseWhileBackground } from "./background-state.js";
import { heldLines } from "./batch.js";
import { coveredBeforeCall, resolveFailure } from "./diagnose.js";
import { allFramesOf, originOf, reachesOpener } from "./page-origin.js";
import {
  type Engine,
  type EngineFlags,
  type IdentityRef,
  type LaunchedBrowser,
  createEngine,
  engineChoice,
  readModeHumanizeNote,
} from "./engine.js";
import { TabGovernor, type TabView } from "./governor.js";
import {
  type HealthContext,
  NEEDS_AUTH_HOLD_MS,
  healthDue,
  needsAuthMessage,
  readHealth,
  runHealthCheck,
  writeHealth,
} from "./health.js";
import { AgentCursor, CursorInput, agentName, cursorTools, resolveCursor } from "./agent-cursor.js";
import { BrowserDrawnCursor } from "./agent-cursor-cdp.js";
import {
  HumanInput,
  adaptiveSites,
  budgetWatched,
  callHumanizeLevel,
  currentCallLevel,
  humanizeTools,
  withHumanizeLevel,
} from "./human-input.js";
import { identityStateDir } from "./ids.js";
import { idleMs } from "./idle-timer.js";
import {
  DEFAULT_STEP_TIMEOUT_MS,
  HUMAN_STEP_TOOL,
  type StepParams,
  parseStepCall,
  runStep,
  stepBusyMessage,
  stepRunResult,
  stillWaiting,
  stillWaitingResult,
} from "./human-step.js";
import {
  DEFAULT_IDLE_MS,
  type LiveFlags,
  PAGE_INPUT_BY,
  describeChanges,
  formatPause,
  handBackWhenIdle,
  pausedWhileRunningNote,
  resolveLive,
  resumeNote,
  stillUsingMessage,
  timeoutMessage,
  viewRefusal,
} from "./live.js";
import { LiveServer } from "./live-server.js";
import { SidePanel } from "./side-panel.js";
import { appWindowCommand } from "./cli/app-window.js";
import { type LastClick, classifyClick, clickTargetOf, lastClickRefusal } from "./last-click.js";
import { Notifier, RunWatch, notifyOffByEnv } from "./notify.js";
import { MemoryWatch } from "./memory.js";
import { runtimeReport } from "./runtime-stats.js";
import { PageActivity } from "./page-activity.js";
import { pageScriptsOn } from "./page-script-tool.js";
import { names } from "./names.js";
import { NETWORK_TOOLS, redactNetworkText } from "./network-redact.js";
import { finishedRequests, missingResponse, unreadableBody } from "./network-response.js";
import { type PasskeyNote, type PasskeyProbe, PasskeyWatch, createPasskeyProbe } from "./passkey.js";
import { skipInjectRoute } from "./patchright.js";
import {
  type IdentityPolicy,
  blockedMessage,
  disabledTools,
  hostPatterns,
  policyEngineClash,
  policyRefusal,
  privateFileRefusal,
} from "./policy.js";
import { NavigationGuard } from "./policy-guard.js";
import { FlowRecorder, type PendingStep } from "./recorder.js";
import { Recording, tracesTmpDir } from "./recordings.js";
import { Redactor, redactStream, SCRIPT_TOOLS, VaultGuard } from "./redact.js";
import { AgentCode, type ScriptCall, codeUrlRefusal, ownBody, scriptOriginsFile } from "./agent-code.js";
import { UrlMask } from "./url-mask.js";
import { StorageGuard, type StorageSeen } from "./storage-guard.js";
import { StepReports } from "./step-reports.js";
import { type SystemProxy, systemProxy } from "./system-proxy.js";
import { type ExitProxy, checkExit } from "./exit-geo.js";
import { STORAGE_WRITE_TOOLS, maskStorageStateText } from "./storage-mask.js";
import type { ChallengeKind } from "./challenge-markers.js";
import {
  type ChallengeEvent,
  type PageChallenge,
  needsPerson,
  vaultAnswersCode,
  helperAnswersCode,
  recordChallenge,
  watchChallenges,
} from "./reputation.js";
import { installResources } from "./resources.js";
import { BandwidthMeter } from "./bandwidth.js";
import {
  type PageField,
  SENSITIVE_MARK,
  TYPING_TOOLS,
  maskSnapshots,
  secretValues,
  sensitiveFields,
  sensitiveRefusal,
  typesIntoSensitive,
} from "./sensitive.js";
import {
  SESSION_CAPABILITY,
  SESSION_ENDED_METHOD,
  SESSION_META_KEY,
  clientFromMeta,
  sessionFromMeta,
} from "./session.js";
import { type SessionView, TabSharing, viewConfig } from "./sharing.js";
import { DEFAULT_TAB_LOCKS, DIRECT_SESSION, type TabLockPolicy } from "./tab-locks.js";
import { type IdentitySettings, readIdentitySettings, systemTimezone } from "./settings.js";
import {
  DEFAULT_CAPS,
  type DefaultsContext,
  capsEngineClash,
  type EffectiveSettings,
  resolveDefaults,
  systemLocale,
} from "./defaults.js";
import { readDetectedHealth } from "./health-detect.js";
import type { RecordPlan } from "./recordings.js";
import {
  type Providers,
  type StockAccess,
  TURNO_TOOLS,
  type TurnoTool,
  checkTurnoTools,
  ACT_TOOL_NAMES,
  optInTools,
  parseArguments,
} from "./tools.js";
import { DEFAULT_STEP_WAIT_MS, type OpenStep, StepTable } from "./step-wait.js";
import { type SnapshotForm, compactResultText, compactSnapshot, snapshotForm } from "./snapshot-compact.js";
import { SnapshotDeltas } from "./snapshot-delta.js";
import { type Tuning, type TuningFlags, resolveTuning } from "./tuning.js";
import { type UiLocale, uiLocale, uiStrings } from "./ui-strings.js";
import { codeHelper } from "./code-helper.js";
import { VaultRedaction, vaultHasSites, vaultHostsWithoutTotp, vaultTotpHosts } from "./vault.js";
import { VaultAuthenticators } from "./virtual-authenticator.js";
import { recordedLoginMethod } from "./login-passkey.js";
import {
  type BrowserBackendInstance,
  type ClientInfo,
  type IdleTimerLike,
  type McpConfig,
  type ServerBackend,
  type ServerBackendFactory,
  type ToolResult,
  type ToolSchemaJson,
  type UpstreamContext,
  type UpstreamTab,
  type UpstreamTool,
  type ZodObject,
  backendContext,
  toMcpTool,
  upstream,
} from "./upstream.js";
import { type BrowserWatch, PlainWatch } from "./watch.js";
import { BatchHints } from "./batch-hint.js";
import { CpuMeter } from "./cpu-metrics.js";

/**
 * turno-browser as the MCP server host.
 *
 * The command line is parsed by upstream's own option definitions (`decorateMCPCommand`), so
 * every Playwright MCP flag, its help text and its errors stay as they were; only the action
 * is turno's. The config is resolved by upstream (`resolveCLIConfigForMCP`: file, environment,
 * flags). Then, per MCP session, a `SessionBackend`:
 *
 * - lists the stock tools (upstream's `filteredTools`, rendered like upstream renders them),
 *   then the turno tools, then the tools a page registers through WebMCP;
 * - launches the browser on the first call that needs it, through the engine module, and
 *   wraps the context in upstream's `BrowserBackend`, which runs every stock tool;
 * - after the browser closes (idle limit, `browser_close`, a crash) launches it again on the
 *   next call, with the same profile;
 * - runs the tab governor on that browser and wraps each stock call with it: a parked
 *   tab loads again before a call uses it, and what the governor did since the last call is
 *   added to the result; a click or type that fails because of the element gets an error that
 *   says what is in the way (`diagnose.ts`);
 * - gives each browser its own copy of the config, so the identity's `settle` and a batch's
 *   snapshot-free steps change only that session;
 * - with `"sharing": "tabs"`, serves several agent sessions (mcpd's `_meta["io.turno/session"]`)
 *   in that one browser, each with its own backend, current tab and tab locks (`sharing.ts`);
 * - lists natural language actions when a model answers them, per connection (`act-chain.ts`:
 *   MCP sampling of that client, an API key in the environment, a subscription CLI on PATH, or
 *   the provider identity.json names), and captcha solving when a solver key is configured
 *   (`captcha.ts`), and hands those tools MCP sampling, routed to the calling session, when the
 *   client offers it;
 * - with the live view on (identity.json `live`, `--live`), holds every browser call while the
 *   user has paused the agent, and tells the held call what changed (`live.ts`, `live-server.ts`);
 *   a person step (`browser_request_human`, `human-step.ts`) holds them the same way, with the live
 *   view or without it (`watch.ts`);
 * - with a policy in identity.json (`policy.ts`), leaves its disabled tools out of the list and
 *   refuses them, checks every main-frame navigation against its allowed hosts
 *   (`policy-guard.ts`), and fails the call that met a blocked one;
 * - masks password and one-time code fields in every page snapshot and hides their values from
 *   every result, whoever typed them, refuses the agent's typing into them (`sensitive.ts`), drops
 *   credential values from network output (`network-redact.ts`), and says when a result ends on
 *   a challenge page (`reputation.ts`).
 *
 * stdio, the transport mcpd and every agent use, is served by turno with the MCP SDK.
 * `--port` keeps upstream's HTTP server (Host check, streamable HTTP and SSE) serving the
 * same session backends.
 */

const PACKAGE_VERSION = (
  JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")) as { version: string }
).version;

/** The name and version the server reports in `initialize`. */
export const SERVER_INFO = { name: "turno-browser", version: PACKAGE_VERSION };

export interface HostOptions {
  config: McpConfig;
  cliOptions: Record<string, unknown>;
  /** Turno tools of this host (default: `TURNO_TOOLS`). */
  turnoTools?: readonly TurnoTool[];
  /** The engine for every launch, instead of the one the config selects (tests inject a fake). */
  engine?: Engine;
  /** The identity served (`--identity`): its runtime lock, settings, session health and reputation log. */
  identity?: IdentityRef;
  /** The `turno-browser-mcp` tab governor and throttling flags; they win over identity.json. */
  tuning?: TuningFlags;
  /** The secret store the vault reads (tests inject a fake); default: this machine's. */
  vaultStore?: SecretStore;
  /** With `"sharing": "tabs"`: how long a call waits for a held tab, and when an idle session lets go. */
  tabLocks?: Partial<TabLockPolicy>;
  /** `--engine` and `--attach`; they win over identity.json. */
  engineFlags?: EngineFlags;
  /** Stand-ins for the opt-in providers (tests inject fakes). */
  providers?: Providers;
  /** `--live` and `--live-wait`; they win over identity.json `live`. */
  live?: LiveFlags;
  /** Reads the memory pressure for `resources: "auto"` (tests inject one); default: turno-core's. */
  memory?: PressureProbe;
  /** How page snapshots leave the server; default: `TURNO_BROWSER_SNAPSHOT`, else delta. */
  snapshot?: SnapshotForm;
}

export interface Host {
  config: McpConfig;
  /**
   * Stock tools first, in upstream's order, then turno's. `sampling`: whether the connection's
   * client offers MCP sampling, which can be all natural language actions have to answer them.
   */
  listTools(client?: { sampling: boolean }): ToolSchemaJson[];
  factory: ServerBackendFactory;
  /** Hides vault values in a text this server is about to send. */
  redact(text: string): string;
  /** The live view server, when the live view is on for the identity served. */
  live?: LiveServer;
}

/** Tells the client a long call is still at work: MCP progress, when the call asked for it. */
type Progress = (elapsedMs: number, message: string) => void;

/** Why a script tool may not run, or why its result may not leave (`scriptRisk`). */
type ScriptRisk = "vault-code" | "unconfirmed" | "held" | "nearby" | "unreadable";

/**
 * The page a call decided on: the page a script tool was checked on, or the page a replay step
 * holds before it types a sensitive or secret-store value. The call acts there and nowhere else:
 * while it runs (`pinned.run`), upstream's tab tools take that page instead of the tab current by
 * then (`pinTabs`), and the call is refused, before it acts, once that page closed or showed
 * another document (`pinRefusal`).
 */
interface PagePin {
  page: Page;
  /** What acts there, for the refusal: a tool's name, or a replay step. */
  what: string;
  /** Since the check: "closed", or "showed another document". */
  moved?: string;
  /** Released once the call is over: work it started that outlives it is not pinned. */
  active: boolean;
  release(): void;
}

const pinned = new AsyncLocalStorage<PagePin>();

/** Pins `page` for `what`, from now on (`PagePin`). */
function pinPage(page: Page, what: string): PagePin {
  const main = page.mainFrame();
  const pin: PagePin = { page, what, active: true, release: () => {} };
  const navigated = (frame: Frame) => {
    if (frame === main) pin.moved ??= "showed another document";
  };
  const closed = () => {
    pin.moved = "closed";
  };
  page.on("framenavigated", navigated);
  page.once("close", closed);
  if (page.isClosed()) pin.moved = "closed";
  pin.release = () => {
    pin.active = false;
    page.off("framenavigated", navigated);
    page.off("close", closed);
  };
  return pin;
}

/** Why a pinned call does not act now: its page closed or showed another document since. */
function pinRefusal(pin: PagePin): string | undefined {
  if (!pin.moved) return undefined;
  return `${pin.what} did not go ahead: the page it was checked on ${pin.moved} before it could act there, and it acts on no other tab. Nothing was done; check the page and call it again.`;
}

/** Contexts whose tab lookups honor the pin of the call that runs (`pinTabs`). */
const pinnable = new WeakSet<UpstreamContext>();

/**
 * Upstream's tab tools take the tab they act on with `ensureTab` as they start, and the result's
 * snapshot reads `currentTabOrDie`: in a pinned call both give the pinned page's tab, and
 * `ensureTab` throws when that page closed or showed another document since the check, so the
 * call fails without acting. Outside a pinned call they are upstream's own.
 */
function pinTabs(ctx: UpstreamContext | undefined): void {
  if (!ctx || pinnable.has(ctx)) return;
  pinnable.add(ctx);
  const own = ctx as unknown as { ensureTab(): Promise<UpstreamTab>; currentTabOrDie(): UpstreamTab };
  const ensureTab = own.ensureTab.bind(ctx);
  const currentTabOrDie = own.currentTabOrDie.bind(ctx);
  const tabOf = (pin: PagePin) => ctx.tabs().find((tab) => tab.page === pin.page);
  own.ensureTab = async () => {
    const pin = pinned.getStore();
    if (!pin?.active) return await ensureTab();
    await ctx.ensureBrowserContext();
    const tab = tabOf(pin);
    if (!tab) pin.moved = "closed";
    const why = pinRefusal(pin);
    if (why || !tab) throw new Error(why);
    return tab;
  };
  own.currentTabOrDie = () => {
    const pin = pinned.getStore();
    return (pin?.active ? tabOf(pin) : undefined) ?? currentTabOrDie();
  };
}

/** Runs `act` pinned to `pin`'s page, on the tabs of `backend`. */
function onPinned<T>(pin: PagePin | undefined, backend: BrowserBackendInstance, act: () => Promise<T>): Promise<T> {
  if (!pin) return act();
  pinTabs(backendContext(backend));
  return pinned.run(pin, act);
}

/** The pin of the call that runs, while it is active. */
function activePin(): PagePin | undefined {
  const pin = pinned.getStore();
  return pin?.active ? pin : undefined;
}

/**
 * The script calls of the tool call that runs: the call watchdog marks them answered when it
 * answers that call, so a tab the agent moves to afterwards is not counted as theirs.
 */
const answeredCalls = new AsyncLocalStorage<Set<ScriptCall>>();

/** A tool call's script tool, once let run (`refuseScript`): the page it runs on, and its call. */
interface ScriptScope {
  pin?: PagePin;
  calls: ScriptCall[];
}

/** Upstream joins the text parts of a result into one (`mergeTextParts`). */
export function mergeTextParts(result: ToolResult): ToolResult {
  const content: ToolResult["content"] = [];
  const texts: string[] = [];
  for (const part of result.content) {
    if (part.type === "text") {
      texts.push((part as { text: string }).text);
      continue;
    }
    if (texts.length) {
      content.push({ type: "text", text: texts.join("\n") });
      texts.length = 0;
    }
    content.push(part);
  }
  if (texts.length) content.push({ type: "text", text: texts.join("\n") });
  return { ...result, content };
}

/**
 * Adds what the tab governor did to a stock tool's result: parked tabs are marked in a tab list,
 * and closed or parked tabs are listed in a last section (under `turno.tabs` in JSON). With the
 * low-resource preset, a note when memory runs low follows (under `turno.memory`).
 */
function withGovernor(
  result: ToolResult,
  governor: TabGovernor,
  json: boolean,
  owner?: string,
  view?: TabView,
  memory?: string,
): ToolResult {
  const notes = governor.takeNotes(owner);
  const first = result.content[0];
  if (!first || first.type !== "text") return result;
  let text = governor.annotateTabs((first as { text: string }).text, view);
  if (notes.length || memory) {
    if (json) {
      try {
        const payload = JSON.parse(text) as Record<string, unknown>;
        const turno = { ...(notes.length ? { tabs: notes } : {}), ...(memory ? { memory } : {}) };
        text = JSON.stringify({ ...payload, turno }, null, 2);
      } catch {
        /* not JSON after all: leave it */
      }
    } else {
      if (notes.length) text += `\n### Tab governor\n${notes.map((n) => `- ${n}`).join("\n")}`;
      if (memory) text += `\n### Memory\n- ${memory}`;
    }
  }
  return { ...result, content: [{ ...first, text }, ...result.content.slice(1)] };
}

/** What a step of a batch, a replay or an act run meets once the user pauses the agent. */
const PAUSED_STEP = "The user paused the browser";

/** A held call's result with the resume note first (under `turno.live` in JSON). */
function withNote(result: ToolResult, note: string, json: boolean, key = "live", value: unknown = note): ToolResult {
  const first = result.content[0];
  if (!first || first.type !== "text") return { ...result, content: [{ type: "text", text: note }, ...result.content] };
  const text = (first as { text: string }).text;
  if (json) {
    try {
      const payload = JSON.parse(text) as Record<string, unknown>;
      const turno = (payload.turno ?? {}) as Record<string, unknown>;
      const out = JSON.stringify({ ...payload, turno: { ...turno, [key]: value } }, null, 2);
      return { ...result, content: [{ ...first, text: out }, ...result.content.slice(1)] };
    } catch {
      /* not JSON after all: put the note first */
    }
  }
  return { ...result, content: [{ ...first, text: `${note}\n\n${text}` }, ...result.content.slice(1)] };
}

function errorResultOf(text: string): ToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

function errorResult(message: string, json: boolean): ToolResult {
  return {
    content: [
      {
        type: "text",
        text: json ? JSON.stringify({ isError: true, error: message }, null, 2) : `### Error\n${message}`,
      },
    ],
    isError: true,
  };
}

/** How long a one-time code read from a page stays redacted, as a vault one-time code. */
const FIELD_CODE_MS = 10 * 60_000;
/** Longest a result waits for the challenge check of the page it ended on. */
const CHALLENGE_WAIT_MS = 2_000;

/** One line per wait after an action: its time and how it ended. */
function waitNote(reports: readonly SettleReport[]): string {
  return reports
    .map((r) => `${r.ms} ms, ${r.outcome}${r.cause ? ` (${r.cause})` : ""}, ${r.requests} requests`)
    .join("\n");
}

/** A note after the rest of a result (under `turno.<key>` in JSON). */
function withTrailer(result: ToolResult, title: string, note: string, key: string, json: boolean): ToolResult {
  const first = result.content[0];
  if (!first || first.type !== "text")
    return { ...result, content: [...result.content, { type: "text", text: `### ${title}\n${note}` }] };
  const text = (first as { text: string }).text;
  if (json) {
    try {
      const payload = JSON.parse(text) as Record<string, unknown>;
      const turno = (payload.turno ?? {}) as Record<string, unknown>;
      const out = JSON.stringify({ ...payload, turno: { ...turno, [key]: note } }, null, 2);
      return { ...result, content: [{ ...first, text: out }, ...result.content.slice(1)] };
    } catch {
      /* not JSON after all: add a section */
    }
  }
  return { ...result, content: [{ ...first, text: `${text}\n### ${title}\n${note}` }, ...result.content.slice(1)] };
}

/** The notification's words for each kind of challenge page. */
const CHALLENGE_SHOWS: Record<ChallengeKind, string> = {
  captcha: "shows a captcha",
  verify: "shows a check for a person",
  code: "asks for a one-time code",
  block: "blocks this browser",
  locked: "says the account is locked",
  "signed-out": "says the session ended",
};

/**
 * The one-time code helper as the host sees it: set and usable, unset, or set with a value that
 * cannot be used (`problem`, the reason). Such a helper answers no code page; the agent, the
 * person and the server's stderr are told instead.
 */
function codeHelperState(env: NodeJS.ProcessEnv): { set: boolean; problem?: string } {
  try {
    return { set: codeHelper(env) !== undefined };
  } catch (err) {
    return { set: false, problem: (err as Error).message };
  }
}

/** What the agent and the person read about a one-time code helper that cannot be used. */
function helperProblemNote(problem: string): string {
  return `The one-time code helper is set but cannot be used (${problem}), so browser_login cannot ask it: the person should run turno-browser doctor.`;
}

/**
 * What the agent reads when the page it ended on is a challenge (`reputation.ts`), and which way
 * it goes: a captcha widget to the configured solver (`solver` says where its key came from),
 * anything else, or any captcha without a solver key, to a person.
 */
function challengeNote(
  event: PageChallenge,
  solver: string | undefined,
  codeBy?: "vault" | "helper",
  helperProblem?: string,
): string {
  if (event.kind === "code") {
    const from = event.markers.filter((m) => m.startsWith("channel: ")).map((m) => m.slice("channel: ".length));
    const sent = from.length ? ` (${from.join(" or ")})` : "";
    if (codeBy === "helper")
      return `This page (${event.site}) asks for a one-time code${sent}. The person set a one-time code helper and the vault keeps this site's sign-in: call browser_login, which asks the helper for the code and waits for it. If it fails or finds none, ask the person, and never type a guessed code, which can lock the account.`;
    if (codeBy === "vault")
      return `This page (${event.site}) asks for a one-time code${sent}. The vault keeps this site's one-time code secret: call browser_login, which types the current code.`;
    const unusable = helperProblem ? ` ${helperProblemNote(helperProblem)}` : "";
    return `This page (${event.site}) asks for a one-time code${sent}. Only the account's owner has it: ask the person for it (with browser_request_human, if this server offers it), and never type a guessed code, which can lock the account.${unusable}`;
  }
  if (event.kind === "signed-out")
    return `This page (${event.site}) says the session ended. Sign in again with browser_login if the vault has this site; otherwise ask the person (with browser_request_human, if this server offers it).`;
  if (event.kind === "locked")
    return `This page (${event.site}) says the account is locked or suspended. Do not try to sign in again: more tries can keep it locked. Tell the person (with browser_request_human, if this server offers it) and stop work on this site.`;
  const what =
    event.kind === "captcha"
      ? "a captcha"
      : event.kind === "verify"
        ? "a check that asks whether a person is there"
        : "a page that blocks this browser (or limits how often it may ask)";
  if (event.kind === "captcha" && solver)
    return `This page (${event.site}) shows ${what}. A captcha solver is configured (${solver}): call browser_solve_captcha, then submit the form; if it finds no widget it can answer, ask the person with browser_request_human.`;
  const who = event.kind === "captcha" ? "No captcha solver key is configured, so a person" : "A person";
  return `This page (${event.site}) shows ${what}. ${who} should handle it: ask them to (with browser_request_human, if this server offers it), and go on once they are done.`;
}

/** The host of an address, or the address when it has none. */
function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/**
 * A call's arguments with the URL credentials the agent was shown masked put back, in every
 * `url` argument at any depth (a navigation, a new tab, a batch step): the agent can open a link
 * it read without ever reading its token (`url-mask.ts`).
 */
function withUrlsRestored<T>(value: T, redactor: Redactor): T {
  return mapUrls(value, (url) => redactor.restoreUrl(url));
}

/**
 * The same arguments with their URL credentials masked again: what a recorded flow keeps on disk.
 * A path segment masked only by its shape is saved as it is, so a later server can replay it.
 */
function withUrlsMasked<T>(value: T, redactor: Redactor): T {
  return mapUrls(value, (url) => redactor.flowText(url));
}

/** `value` with `fn` applied to every string under a `url` key, at any depth. */
function mapUrls<T>(value: T, fn: (url: string) => string): T {
  if (Array.isArray(value)) return value.map((v) => mapUrls(v, fn)) as T;
  if (!value || typeof value !== "object") return value;
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    const next = k === "url" && typeof v === "string" ? fn(v) : mapUrls(v, fn);
    if (next !== v) changed = true;
    out[k] = next;
  }
  return changed ? (out as T) : value;
}

/** A result's text parts with credentials replaced (`network-redact.ts`). */
function redactNetworkResult(result: ToolResult): ToolResult {
  return {
    ...result,
    content: result.content.map((part) =>
      part.type === "text" ? { ...part, text: redactNetworkText((part as { text: string }).text) } : part,
    ),
  };
}

/**
 * One MCP session. Implements upstream's server backend contract, so upstream's HTTP server
 * can serve it as well as turno's stdio server.
 */
/** A session's running browser, as the host drives it. */
/**
 * The idle limit as a session sees it: it counts from the end of the last tool call and never
 * while one runs. Upstream's `BrowserBackend` pokes the timer at the start of a call only, so a
 * call that took longer than the limit (a slow page, a busy machine, a short `TURNO_BROWSER_IDLE`)
 * had Chrome closed under it and failed with "Target page, context or browser has been closed".
 */
export class CallIdleTimer implements IdleTimerLike {
  private calls = 0;
  constructor(
    private readonly inner: IdleTimerLike,
    /** False once the browser closed: counting again would only close it a second time. */
    private readonly open: () => boolean,
  ) {}

  /** Upstream's poke at the start of a call: ignored while a call holds the timer. */
  poke(): void {
    if (this.calls === 0 && this.open()) this.inner.poke();
  }

  /** Stops the countdown until the returned function runs (once) at the end of the call. */
  begin(): () => void {
    this.calls++;
    this.inner.dispose();
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      this.calls--;
      this.poke();
    };
  }

  dispose(): void {
    this.inner.dispose();
  }
}

/** One tab of the open browser, for `tabs <id>` (`SessionBackend.tabRows`). */
export interface TabRow {
  /** Its number in `browser_tabs`. */
  index: number;
  /** A parked tab's own address, not about:blank. */
  url: string;
  title: string;
  parked: boolean;
  /** With `"sharing": "tabs"`: the session that holds it, else the last one that worked in it. */
  session: string | null;
  held: boolean;
  /** How long ago a session last took it; null when none did. */
  idleMs: number | null;
}

/** `page.title()`, or "" when it does not come within `ms`. */
async function titleWithin(page: Page, ms: number): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve(""), ms);
  });
  try {
    return await Promise.race([page.title().catch(() => ""), late]);
  } finally {
    clearTimeout(timer);
  }
}

interface Running {
  backend: BrowserBackendInstance;
  /** The config this browser's `BrowserBackend` reads on every call (a copy per launch). */
  config: McpConfig;
  launched: LaunchedBrowser;
  governor: TabGovernor;
  tuning: Tuning;
  /** Attach mode: the file chooser, console log and downloads of each tab (`attach-tabs.ts`). */
  attachTabs?: AttachTabs;
  /** With the low-resource preset: the note for tool results when memory runs low. */
  memory?: MemoryWatch;
  /** The idle limit, held by every call in flight. */
  idle?: CallIdleTimer;
  /** `"sharing": "tabs"`: each session's backend and its tab locks. */
  sharing?: TabSharing;
  /** Traces and screenshots of this browser, when identity.json `record` asks for them. */
  recording?: Recording;
  /** Human-like input, when humanize is on: also types a `browser_login` fill. */
  input?: HumanInput;
  /** The agent cursor, when someone can see the browser (`agent-cursor.ts`). */
  cursor?: AgentCursor;
  /** The language of what the person sees in this browser: the identity's (`ui-strings.ts`). */
  locale: UiLocale;
  /** The policy's domain check, when it has allowedDomains (`policy-guard.ts`). */
  guard?: NavigationGuard;
  /** The passkey prompts of this browser's pages (`passkey.ts`). */
  passkeys?: PasskeyWatch;
  /** Wraps a page's credential methods while the agent acts on it (`passkey.ts`). */
  passkeyProbe?: PasskeyProbe;
  /** Chrome's virtual authenticator for the vault's passkeys (`virtual-authenticator.ts`), on Chrome only. */
  authenticators?: VaultAuthenticators;
  /** The devtools recordings the agent runs in this browser now ("a trace", "a video"). */
  devtools: Set<string>;
  /** The person's own input in this Chrome's window, when it has one (`page-activity.ts`). */
  activity?: PageActivity;
  /** A click that buys, sends, publishes or deletes is the person's (`last-click.ts`). */
  lastClick: boolean;
}

/** Input the agent's own action can still cause after its call ends (a focus moving, a scroll easing out). */
const ACTIVITY_GRACE_MS = 400;

/** How a call went through the pause gate, for the live view's timeline. */
interface GateTrace {
  held?: { ran: boolean };
}

/** Calls that act on no page's content, or leave it: the passkey probe stays out of them. */
const NO_PASSKEY_ARM: ReadonlySet<string> = new Set([
  "browser_navigate",
  "browser_navigate_back",
  "browser_tabs",
  "browser_close",
  "browser_resize",
  "browser_wait_for",
]);

/** The devtools capability's tools that start and stop a recording, and what each records. */
const DEVTOOLS_START: ReadonlyMap<string, string> = new Map([
  ["browser_start_tracing", "a trace"],
  ["browser_start_video", "a video"],
  ["browser_start_recording", "an action recording"],
]);
/**
 * A devtools recording asked for while the vault's authenticator is on (a passkey sign-in or
 * registration): refused, since a trace keeps the DevTools calls that carry the key.
 */
export function refuseDuringCeremony(running: Pick<Running, "authenticators">, name: string): string | undefined {
  const what = DEVTOOLS_START.get(name);
  if (!what || !running.authenticators?.active) return undefined;
  return `${name} cannot start while the vault's passkey authenticator is on a tab (a passkey sign-in or registration): start ${what} once it returns`;
}

const DEVTOOLS_STOP: ReadonlyMap<string, string> = new Map([
  ["browser_stop_tracing", "a trace"],
  ["browser_stop_video", "a video"],
  ["browser_stop_recording", "an action recording"],
]);

class SessionBackend extends EventEmitter implements ServerBackend {
  private clientInfo: ClientInfo | undefined;
  private current: Promise<Running> | undefined;
  /** The backend of the running browser, for the WebMCP tools a page registers. */
  private live: BrowserBackendInstance | undefined;
  private launched: LaunchedBrowser | undefined;
  private disposed = false;
  /** What the last launch records, identity.json `record` and its defaults together. */
  private recordSettings: { flows: boolean } | undefined;
  /** What the exit check found wrong, told once in the next result (`exit-geo.ts`). */
  private exitNote: string | undefined;
  /** That read mode runs with humanize off, told once per server in the next result. */
  private readModeNote: string | undefined;
  private readModeNoted = false;
  /** Child frames found silent per page, until the next result of a call on that page. */
  private readonly silentFrames = new Map<Page, Set<string>>();
  /** Each client session's flow recorder: a recording belongs to the session that started it. */
  private readonly recorders = new Map<string, FlowRecorder>();
  /** The agent name each client session's calls came with (mcpd, a shared host), for the cursor. */
  private readonly clients = new Map<string, string>();
  /** Attach mode: the user's tabs the agent chose with `browser_tabs` select, the only ones it may work in. */
  private readonly chosenUserTabs = new WeakSet<Page>();
  /**
   * Attach mode: the person's tab a result last said the agent has not selected, so a tab list
   * after it does not say it again. Cleared once a tab the agent works in is current again.
   */
  private notedUserTab: Page | undefined;
  /** The once-per-session hint toward browser_batch for pages opened one call each. */
  private readonly batchHints = new BatchHints();
  /** The last whole snapshot each client session was given, for the deltas after its actions. */
  private readonly deltas = new SnapshotDeltas();
  /** When the sensitive fields of a page were last read (a snapshot reads them too). */
  private readonly fieldsRead = new WeakMap<Page, number>();
  /** The dialogs each page shows, oldest first, for the call watchdog's answer (`call-watchdog.ts`). */
  private readonly openDialogs = new WeakMap<Page, OpenDialog[]>();
  /** Pages that show a dialog now, for a call to find one in its tab's family. */
  private readonly dialogPages = new Set<Page>();
  /** Each popup's opener, once known (`page.opener()`). */
  private readonly openerOf = new WeakMap<Page, Page>();
  /** Pages of a Chromium browser, whose protocol says whether a popup still reaches its opener. */
  private readonly chromiumPages = new WeakSet<Page>();
  /** Per session: the part of its running call that has not finished, for the call watchdog. */
  private readonly pendingPart = new Map<string, string>();
  /** Called each time a page opens a dialog (the call watchdog listens while a call runs). */
  private readonly dialogListeners = new Set<(page: Page) => void>();
  /** Where each page last showed a captcha or a check for a person: a person step there is for it. */
  private readonly challengeUrls = new WeakMap<Page, string>();
  /** The challenge check of each page's last load, until a result reports it. */
  private readonly challenges = new WeakMap<Page, Promise<PageChallenge | undefined>>();
  /** The system's notifications of this session's browser (`notify.ts`), from its launch on. */
  private notifier: Notifier | undefined;
  /** Tells the person when the agent is done after a long run of calls. */
  private readonly runs = new RunWatch((steps, ms) =>
    this.notify("the agent is done", `It stopped using the browser after ${steps} steps in ${formatPause(ms)}.`),
  );
  /** The pause gate and the tabs of this browser: the live server, or a plain watch without it. */
  private readonly watch: BrowserWatch;
  /** The person step a call waits for in pieces (`step-wait.ts`), with the watch's pause. */
  private readonly steps: StepTable<StepResultOf>;
  /** How the person step in `steps` holds the browser, as `runStep` reports it (`stepHolds`). */
  private stepHold: { step?: OpenStep<StepResultOf>; since?: number; released: boolean } | undefined;

  constructor(
    private readonly host: {
      config: McpConfig;
      cliOptions: Record<string, unknown>;
      stock: UpstreamTool[];
      stockSchemas: ReadonlyMap<string, ZodObject>;
      /** Why each tool of a capability the server leaves out is refused (`defaultCaps`). */
      offTools: ReadonlyMap<string, string>;
      turno: Map<string, TurnoTool>;
      engine: Engine;
      identity?: IdentityRef;
      tuning: TuningFlags;
      redactor: Redactor;
      guard: VaultGuard;
      /** What the agent's scripts and routes may have left in the browser (`agent-code.ts`). */
      agentCode: AgentCode;
      /** Session cookie and token values, masked in every result (`storage-guard.ts`). */
      storage: StorageGuard;
      vaultStore?: SecretStore;
      /** Keeps the identity's vault values in `redactor` from the first call (`vault.ts`). */
      vaultRedaction?: VaultRedaction;
      /** Wins over identity.json `tabLocks` (tests); the defaults fill the rest. */
      tabLocks: Partial<TabLockPolicy>;
      stockTypes: ReadonlyMap<string, string>;
      providers?: Providers;
      live?: LiveServer;
      /** identity.json `policy` as the server started (`policy.ts`). */
      policy?: IdentityPolicy;
      /** `--engine` and `--attach`, for the engine the defaults resolve against. */
      engineFlags: EngineFlags;
      /** The memory pressure now, for `resources: "auto"`. */
      pressure: () => Promise<PressureLevel>;
      /** How page snapshots leave the server (`snapshot-compact.ts`). */
      snapshotForm: SnapshotForm;
      /** The server's own `--caps`, when given: then it is the whole list. */
      caps?: readonly string[];
      /** What the environment offers natural language actions (`act-chain.ts`). */
      actFallback?: ActFallback;
      /** Where the captcha solver's key comes from, when this server lists browser_solve_captcha. */
      solver?: string;
      /** How long the person's input must stop before an automatic pause ends (tests shorten it). */
      idleMs?: number;
    },
    private readonly title: (clientInfo: ClientInfo) => string,
  ) {
    super();
    this.watch = host.live ?? new PlainWatch();
    this.steps = stepTableOf(this.watch);
  }

  async initialize(clientInfo: ClientInfo): Promise<void> {
    this.clientInfo = clientInfo;
  }

  /** The flow recorder of a client session (identities only). */
  private recorderFor(session: string | undefined): FlowRecorder | undefined {
    const identity = this.host.identity;
    if (!identity) return undefined;
    const key = session ?? DIRECT_SESSION;
    let recorder = this.recorders.get(key);
    if (!recorder) {
      recorder = new FlowRecorder(
        identity,
        this.host.redactor,
        () => this.recordSettings?.flows === true,
        this.host.vaultStore,
      );
      this.recorders.set(key, recorder);
    }
    return recorder;
  }

  dynamicTools(): ToolSchemaJson[] {
    return this.live?.dynamicTools() ?? [];
  }

  /** Before `initialize` (a call that skipped it), the process cwd, as upstream falls back to. */
  private info(): ClientInfo {
    return this.clientInfo ?? { cwd: process.cwd(), clientName: "Playwright MCP" };
  }

  /** The browser of this session, launched on first use and again after it closed. */
  private browser(): Promise<Running> {
    if (this.disposed) return Promise.reject(new Error("the session is closed"));
    if (this.current && this.launched && !this.launched.isOpen()) {
      // Closed (idle limit, crash) before Playwright reported it: let it go and launch again.
      const stale = this.current;
      this.current = undefined;
      this.live = undefined;
      this.launched = undefined;
      void stale.then(({ backend }) => backend.dispose()).catch(() => {});
    }
    if (this.current) return this.current;
    const clientInfo = this.info();
    const { config: hostConfig, cliOptions, stock, engine, identity } = this.host;
    const promise = (async (): Promise<Running> => {
      if (identity) {
        // While the identity's background server runs, it alone launches its browser.
        refuseWhileBackground(identity);
        refuseWhileNeedsAuth(identity);
      }
      const settings = identity ? readIdentitySettings(identity.id, identity.env) : undefined;
      const effective = await this.defaults(settings, hostConfig);
      this.notifier = new Notifier({ enabled: effective.notify.value === true, redactor: this.host.redactor });
      const tuning = resolveTuning(settings, this.host.tuning, effective);
      const locale = uiLocale(settings);
      // The low-resource preset's idle limit, unless the user set one (`resolveTuning`).
      const config =
        tuning.browserIdleMs === undefined
          ? hostConfig
          : { ...hostConfig, timeouts: { ...hostConfig.timeouts, idle: tuning.browserIdleMs } };
      const plan: RecordPlan & { flows: boolean } = {
        flows: effective.record.flows.value === true,
        screenshots: effective.record.screenshots.value === true,
        traces: effective.record.traces.value ?? false,
        ...(settings?.record?.maxSize ? { maxSize: settings.record.maxSize } : {}),
      };
      this.recordSettings = plan;
      const traces = identity && plan.traces;
      const title = this.title(clientInfo);
      const launchedAt = new Date().toISOString();
      const launchStarted = performance.now();
      const launched = await engine.launch({
        // Playwright writes a trace's raw files to tracesDir as it records: an identity's
        // recording keeps them in its own folder instead of the workspace (`recordings.ts`).
        config: traces
          ? {
              ...config,
              browser: {
                ...config.browser,
                launchOptions: { ...config.browser.launchOptions, tracesDir: tracesTmpDir(identity.id, identity.env) },
              },
            }
          : config,
        clientInfo,
        cliOptions,
        title,
        tuning,
        // Proxy credentials read at launch leave no tool result or saved trace unredacted.
        secret: (value, label) => this.host.redactor.add(value, label),
        ...(identity ? { identity } : {}),
      });
      const launchMs = Math.round(performance.now() - launchStarted);
      // The policy the server started with, against the engine a flag or identity.json picked.
      const clash = policyEngineClash(launched.engine, this.host.policy);
      if (clash) {
        await launched.close().catch(() => {});
        throw new Error(clash);
      }
      skipInjectRoute(launched.context);
      // The side panel in the agent's window (on by default with one, `side-panel.ts`): it opens
      // while the rest of the launch goes on, and before the agent's first call runs.
      const liveServer = this.host.live;
      const panelOpening =
        tuning.sidePanel && liveServer && launched.engine === "chrome" && !launched.userBrowser
          ? SidePanel.open(launched.context, {
              offer: (origin) => liveServer.panelOffer(origin),
              log: (line) => process.stderr.write(`turno-browser-mcp: ${line}\n`),
              ...(identity ? { env: identity.env } : {}),
            })
          : undefined;
      // Read mode has no layout to move over: humanize is off there, said once (`readModeHumanizeNote`).
      const readModeNote = readModeHumanizeNote(launched.engine, tuning.humanize);
      if (readModeNote && !this.readModeNoted) {
        this.readModeNoted = true;
        this.readModeNote = readModeNote;
        process.stderr.write(`turno-browser-mcp: ${readModeNote}\n`);
      }
      // Human-like input (`auto` by default): the input tools of this browser run on humanized tabs.
      const humanOptions = identity
        ? {
            persona: identity.id,
            challenged: adaptiveSites(identity.id, identity.env),
            watched: () => budgetWatched(identity.id, identity.env, settings?.health),
          }
        : {};
      const input =
        tuning.humanize.level === "off" || launched.engine === "lightpanda"
          ? undefined
          : new HumanInput(tuning.humanize, humanOptions);
      // With humanize off too, a click lands inside its element rather than on its exact center,
      // at no cost (`HumanInput.offCenter`); read mode lays out no page to aim in. It also takes
      // the level a call asks for, so it gets the identity's persona and sites too.
      const aim =
        input ??
        (launched.engine === "lightpanda"
          ? undefined
          : new HumanInput({ ...tuning.humanize, level: "off" }, humanOptions));
      // Read mode and attach mode never use the identity's Chrome profile, so the profile's
      // health check, challenge log and resource rules do not apply to them. Camoufox keeps a
      // profile of its own, so they do.
      const profile = launched.engine !== "lightpanda" && launched.engine !== "attach";
      if (identity && profile) {
        try {
          await afterIdentityLaunch(
            identity,
            launched,
            (event) => aim?.noteChallenge(event.site),
            (page, found) => this.challenges.set(page, found),
          );
        } catch (error) {
          await launched.close().catch(() => {});
          throw error;
        }
        this.checkExit(identity, launched, config, settings, effective);
      }
      const { BrowserBackend } = upstream().tools;
      const isCurrent = () => this.current === promise;
      let governor: TabGovernor | undefined;
      let attachTabs: AttachTabs | undefined;
      let sharing: TabSharing | undefined;
      let recording: Recording | undefined;
      let meter: BandwidthMeter | undefined;
      let unbindLive: (() => void) | undefined;
      const gone = () => {
        unbindLive?.();
        governor?.dispose();
        sharing?.dispose();
        if (isCurrent()) {
          this.current = undefined;
          this.live = undefined;
          this.launched = undefined;
        }
      };
      const sessionConfig = configForSession(config, cliOptions, tuning);
      let guard: NavigationGuard | undefined;
      const idle = launched.idleTimer ? new CallIdleTimer(launched.idleTimer, () => launched.isOpen()) : undefined;
      // The agent cursor (on when someone can see this browser): the input tools move it. It wraps
      // the humanized tools, so it is the layer next to the page: humanize's pointer path runs
      // through the cursor's mouse and the arrow follows it step by step.
      const seenWindow = config.browser?.launchOptions?.headless !== true || launched.userBrowser === true;
      const cursor = resolveCursor(tuning.cursor, {
        headless: config.browser?.launchOptions?.headless === true && !launched.userBrowser,
        live: this.host.live !== undefined,
        engine: launched.engine,
      })
        ? // `on` draws the named arrow and the badge in the page; `auto` lets Chrome draw (`agent-cursor-cdp.ts`).
          new (tuning.cursor === "on" ? AgentCursor : BrowserDrawnCursor)({
            title,
            locale,
            ...(identity ? { identity: identity.id } : {}),
            blocked: (page) => this.dialogIn(page) !== undefined,
            ...(this.host.live ? { onMark: this.host.live.mark.bind(this.host.live) } : {}),
          })
        : undefined;
      const humanized = aim ? humanizeTools(stock, aim) : stock;
      // Every backend of this browser (each session's too, with "sharing": "tabs") runs these tools.
      const pathsOn = () => (currentCallLevel() ?? tuning.humanize.level) !== "off";
      const tools = cursor ? cursorTools(humanized, new CursorInput(cursor, pathsOn)) : humanized;
      const backend = new BrowserBackend(sessionConfig, launched.context, tools, {
        ...(idle ? { idleTimer: idle } : {}),
        dispose: async () => {
          gone();
          meter?.close();
          await recording?.close().catch(() => {});
          await launched.close();
        },
      });
      const chromium =
        launched.engine === "chrome" ||
        launched.engine === "attach" ||
        (launched.engine === "upstream" && launched.context.browser()?.browserType().name() === "chromium");
      // Every snapshot of every page masks its password and one-time code fields.
      const masked = new WeakSet<Page>();
      const mask = (page: Page) => {
        if (masked.has(page)) return;
        masked.add(page);
        // First, so the masking's own read of the fields runs inside the bounded snapshot.
        boundSnapshots(page, (frames) => this.noteSilentFrames(page, frames));
        maskSnapshots(page, (fields) => this.noteFields(page, fields));
        // The origins of its blank and srcdoc frames, for deciding a dialog's message at once.
        this.host.guard.observe(page);
        if (chromium) this.chromiumPages.add(page);
        // Upstream listens for dialogs on every page already, so these change nothing for the page.
        // A popup's opener: a dialog in the popup holds the opener's calls too (they share a
        // renderer), so the opener is known before the dialog is told about.
        const opener = Promise.resolve()
          .then(() => page.opener())
          .then((o) => {
            if (o) this.openerOf.set(page, o);
          })
          .catch(() => {});
        page.on("dialog", (dialog) => {
          // A dialog of a page that holds filled values, or of one whose scripts may reach such
          // a page (its popup or opener, a page or frame of its origin, a frame with a blank or
          // opaque origin): a script may have put a value in its message in a form no redaction
          // matches, so the message is withheld wherever it would show. Decided now, as the
          // dialog opens, on the dialog itself: this listener runs before upstream's (it is
          // added first), which reads the message for its modal state as the dialog shows.
          const withheld = this.host.guard.heldNear(page, (p) => this.openerOf.get(p));
          const message = dialog.message();
          if (withheld) dialog.message = () => WITHHELD_DIALOG_MESSAGE;
          this.openDialogs.set(page, [
            ...(this.openDialogs.get(page) ?? []),
            { type: dialog.type(), message: withheld ? "" : message, ...(withheld ? { withheld } : {}) },
          ]);
          this.dialogPages.add(page);
          void opener.then(() => {
            for (const listener of this.dialogListeners) listener(page);
          });
        });
        page.on("dialogclosed", () => {
          const left = (this.openDialogs.get(page) ?? []).slice(1);
          this.openDialogs.set(page, left);
          if (!left.length) this.dialogPages.delete(page);
        });
        page.once("close", () => this.dialogPages.delete(page));
      };
      for (const page of launched.context.pages()) mask(page);
      launched.context.on("page", mask);
      this.host.agentCode.userBrowser = launched.userBrowser === true;
      // An identity's own Chrome profile keeps what a script left for a site across restarts, so
      // the origins a script of the agent reached are kept with the identity too.
      const keeper = this.host.identity;
      if (keeper && launched.engine === "chrome" && !launched.userBrowser)
        this.host.agentCode.persistTo(
          scriptOriginsFile(keeper.id, keeper.env),
          (origin) => `${names().identity("clear-site", keeper.id)} ${origin}`,
        );
      this.host.agentCode.watch(launched.context);
      // From the first request on, for every backend and view on this context (`unreadableBody`).
      finishedRequests(launched.context);
      try {
        await backend.initialize(clientInfo);
        this.hookUpstream(backend, launched.context, launched.engine);
        // Upstream sets its own routes (--allowed-origins, --blocked-origins) when it first builds
        // the tab list, not in initialize: built here, they come before the two routes below,
        // which then run first. Not in attach mode, which builds it later (its first newTab) so
        // the person's tabs are held from the start (`attach-tabs.ts`), and which has neither route.
        if (!launched.userBrowser) await backendContext(backend)?.ensureBrowserContext();
        // After upstream's own routes, so this one runs first and hands every request it does not
        // block or serve on to them.
        if (identity && profile) {
          const resources = await installResources(
            launched.context,
            tuning.resources,
            join(identityStateDir(identity.id, identity.env), "resource-cache"),
          );
          meter = new BandwidthMeter(identity.id, identity.env).attach(
            launched.context,
            (request) => resources?.served.has(request) ?? false,
          );
        }
        // Last of the routes set at launch (upstream's and the resource route above), so it runs
        // before those: Playwright runs the route registered last first. A route the agent adds
        // later (browser_route) would run before it, which is why the policy turns the network
        // tools off with allowedDomains.
        const patterns = hostPatterns(this.host.policy);
        if (patterns) guard = await NavigationGuard.install(launched.context, patterns);
        // Never in read or attach mode: the engine refuses traces and screenshots there first.
        const idleLimit = idleMs(sessionConfig);
        if (identity && profile)
          recording = await Recording.open({
            identity,
            settings: plan,
            context: launched.context,
            redactor: this.host.redactor,
            guard: this.host.guard,
            title,
            ...(idleLimit ? { idleMs: idleLimit } : {}),
            beforeSave: async () => {
              await Promise.all(launched.context.pages().map((page) => this.readFields(page)));
            },
          });
      } catch (error) {
        await launched.close();
        throw error;
      }
      if (tuning.sharing === "tabs") {
        const forViews = viewConfig(sessionConfig);
        sharing = new TabSharing({
          context: launched.context,
          root: { backend, config: sessionConfig },
          policy: { ...DEFAULT_TAB_LOCKS, ...tuning.tabLocks, ...this.host.tabLocks },
          log: (line) => process.stderr.write(`turno-browser-mcp: ${line}\n`),
          createView: async () => {
            const config = viewConfig(forViews);
            const view = new BrowserBackend(config, launched.context, tools, {});
            await view.initialize(clientInfo);
            this.hookUpstream(view, launched.context, launched.engine);
            return { backend: view, config };
          },
        });
      }
      const shared = sharing;
      // What `status` shows of this browser (`runtime-stats.ts`): kept current as pages change.
      let report: (() => void) | undefined;
      governor = new TabGovernor(launched.context, tuning.tabs, {
        onChange: () => report?.(),
        current: () => backendContext(backend)?.currentTab()?.page,
        tabs: () =>
          backendContext(backend)
            ?.tabs()
            .map((t) => t.page) ?? [],
        ...(shared
          ? {
              protected: () => shared.protectedPages(),
              owner: (page) => shared.owner(page),
              adopt: (page) => shared.adopt(page),
            }
          : {}),
        ...(launched.userBrowser
          ? {
              ownedOnly: true,
              onOwn: (page) => {
                launched.own?.(page);
                attachTabs?.update();
              },
            }
          : {}),
      });
      governor.start();
      if (identity) {
        const stats = runtimeReport(identity.id, identity.env);
        const tabs = governor;
        report = () => {
          const navigated = tabs.lastNavigation();
          stats.set(this, {
            engine: launched.engine,
            pid: launched.pid ?? null,
            launchedAt,
            launchMs,
            pages: tabs.counts(),
            lastNavigationAt: navigated === undefined ? null : new Date(navigated).toISOString(),
          });
        };
        report();
        backend.once("disconnected", () => {
          report = undefined;
          stats.delete(this);
        });
      }
      if (launched.userBrowser) {
        // The evidence that a tab without an opener is the agent's: upstream creates each one
        // (the tab at connect, `browser_tabs` new, a navigation with no tab open) through this
        // context's `newPage`. A tab the user opens never comes through it.
        const tabs = governor;
        const context = launched.context;
        const newPage = context.newPage.bind(context);
        context.newPage = (async (...args: Parameters<typeof newPage>) => {
          const page = await newPage(...args);
          tabs.ownCreated(page);
          return page;
        }) as typeof context.newPage;
        // The person's tabs keep their file chooser and stay out of the console log from the moment
        // upstream makes a tab of them, which the first `newTab` below does for every open page.
        const upstreamTabs = backendContext(backend);
        if (upstreamTabs) {
          const works = (page: Page) => tabs.governs(page) || this.chosenUserTabs.has(page);
          attachTabs = new AttachTabs(upstreamTabs, launched.context, works);
        }
        // The user's browser: the agent starts in a tab of its own, so its first navigation
        // never replaces one of the user's pages (upstream would pick the first open tab).
        try {
          const tab = await backendContext(backend)?.newTab();
          if (tab) governor.own(tab.page);
        } catch (error) {
          governor.dispose();
          await launched.close();
          throw error;
        }
      }
      // The watch (the live server, or a plain one without the live view) holds this browser
      // during a pause: the user's own, or a person step's.
      {
        const tabs = governor;
        let endIdle: (() => void) | undefined;
        unbindLive = this.watch.bind({
          context: launched.context,
          engine: launched.engine,
          userBrowser: launched.userBrowser === true,
          ...(shared ? { owner: (page) => shared.owner(page) } : {}),
          urlOf: (page) => tabs.parkedUrl(page) ?? page.url(),
          // While the user has the browser, the idle limit does not close it, the tab governor
          // parks and closes nothing (a popup the user opens stays), and no trace records it.
          onPause: async (cue) => {
            tabs.beginPause();
            endIdle = idle?.begin();
            await cursor?.setPaused(launched.context.pages(), true, cue);
            await recording?.pauseForUser();
          },
          onResume: () => {
            endIdle?.();
            endIdle = undefined;
            tabs.endPause();
            void cursor?.setPaused(launched.context.pages(), false);
          },
        });
      }
      // Chrome's virtual authenticator for the vault's passkeys: Camoufox and read mode have none.
      const authenticators =
        launched.engine === "chrome" || launched.engine === "attach"
          ? new VaultAuthenticators(launched.context)
          : undefined;
      const watched = this.watchPasskeys(launched, governor, locale, authenticators);
      const sidePanel = await panelOpening;
      if (sidePanel) launched.context.browser()?.once("disconnected", () => void sidePanel.close());
      backend.on("dynamictoolschange", () => this.emit("dynamictoolschange"));
      backend.once("disconnected", () => {
        void authenticators?.closeAll();
        recording?.abandon();
        gone();
        void backend.dispose().catch(() => {});
      });
      if (isCurrent()) {
        this.live = backend;
        this.launched = launched;
      }
      return {
        backend,
        config: sessionConfig,
        launched,
        governor,
        tuning,
        ...(attachTabs ? { attachTabs } : {}),
        ...(tuning.lowResources ? { memory: new MemoryWatch() } : {}),
        ...(idle ? { idle } : {}),
        ...(sharing ? { sharing } : {}),
        ...(recording ? { recording } : {}),
        // browser_login types through it too, at the level of the call.
        ...(aim ? { input: aim } : {}),
        ...(cursor ? { cursor } : {}),
        locale,
        ...(guard ? { guard } : {}),
        ...(watched ? { passkeys: watched.watch, passkeyProbe: watched.probe } : {}),
        ...(authenticators ? { authenticators } : {}),
        devtools: new Set<string>(),
        // A person can only type over the agent in a Chrome window: headless, they use the live
        // view, which pauses the agent itself. Camoufox has no utility world to listen from.
        ...(seenWindow && (launched.engine === "chrome" || launched.engine === "attach")
          ? { activity: new PageActivity((page) => this.dialogIn(page) !== undefined) }
          : {}),
        lastClick: effective.lastClick.value === true,
      };
    })();
    promise.catch(() => {
      if (this.current === promise) this.current = undefined;
    });
    this.current = promise;
    return promise;
  }

  /**
   * The defaults of this launch (`defaults.ts`): what the context says about the browser about
   * to start, resolved against identity.json and the server's flags.
   */
  private async defaults(settings: IdentitySettings | undefined, config: McpConfig): Promise<EffectiveSettings> {
    const { identity, engineFlags, tuning, live } = this.host;
    let choice = "default";
    try {
      choice = engineChoice(engineFlags, settings).kind;
    } catch {
      /* the engine's launch reports a setting that does not resolve */
    }
    const userArgs = (config.browser.launchOptions.args as string[] | undefined) ?? [];
    const ctx: DefaultsContext = {
      identity: identity !== undefined,
      headless: config.browser.launchOptions.headless === true,
      engine: choice === "default" ? "chrome" : choice,
      pressure: await this.host.pressure().catch(() => "normal" as const),
      ...(this.host.policy ? { policy: this.host.policy } : {}),
      serverUserAgent:
        config.browser.contextOptions?.userAgent !== undefined ||
        config.browser.launchOptions.proxy !== undefined ||
        userArgs.some((a) => a.startsWith("--user-agent") || a.startsWith("--proxy-server")),
      ...(identity ? { systemLocale: cachedSystemLocale() } : {}),
      ...(identity ? optional("detectedHealth", readDetectedHealth(identity.id, identity.env)) : {}),
      ...(this.host.caps ? { caps: this.host.caps } : {}),
      ...(this.host.actFallback ? { actFallback: this.host.actFallback } : {}),
      ...(identity ? { captchaKey: captchaKeyOf(identity.env) } : {}),
      serverProxy:
        config.browser.launchOptions.proxy !== undefined || userArgs.some((a) => a.startsWith("--proxy-server")),
      ...(identity && settings?.proxy === undefined ? { systemProxy: cachedSystemProxy() ?? null } : {}),
      notifyOff: notifyOffByEnv(identity?.env ?? process.env),
    };
    return resolveDefaults(settings, ctx, {
      ...(live ? { live: true } : { live: false }),
      ...(tuning.resources ? { resources: tuning.resources } : {}),
      ...(tuning.humanize ? { humanize: tuning.humanize } : {}),
      ...(tuning.sharing ? { sharing: tuning.sharing } : {}),
      ...(tuning.backgroundThrottling !== undefined ? { backgroundThrottling: tuning.backgroundThrottling } : {}),
    });
  }

  /**
   * `session` is the client session mcpd put in the call's `_meta`. Only turno tools
   * see it; stock tools run exactly as before. Upstream's HTTP server (`--port`) never passes it.
   */
  async callTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    session?: string,
    sample?: Sampler,
    client?: string,
    progress?: Progress,
  ): Promise<ToolResult> {
    const json = !!(args._meta as { json?: boolean } | undefined)?.json;
    // A level in the call's `_meta.humanize` holds for everything the call does (`human-input.ts`).
    const asked = callHumanizeLevel(args);
    if (asked.error) return this.host.redactor.result(errorResult(asked.error, json));
    if (asked.level && currentCallLevel() !== asked.level)
      return await withHumanizeLevel(asked.level, () =>
        this.callTool(name, args, signal, session, sample, client, progress),
      );
    const meta = args._meta as { metrics?: unknown } | undefined;
    if (meta?.metrics === true) {
      const { metrics: _, ...rest } = meta;
      const call = { ...args, _meta: rest };
      const running = await this.current?.catch(() => undefined);
      const page = await this.currentPageOf(session ?? DIRECT_SESSION);
      if (!running || !page)
        return errorResult("there is no tab to measure yet: open a page, then measure the next call", json);
      let meter: CpuMeter;
      try {
        meter = await CpuMeter.start(page, running.launched.engine);
      } catch (error) {
        return errorResult((error as Error).message, json);
      }
      const result = await this.callTool(name, call, signal, session, sample, client, progress).catch((e) => {
        meter.detach();
        throw e;
      });
      return { ...result, content: [...(result.content ?? []), { type: "text", text: await meter.report() }] };
    }
    let limit: number;
    try {
      // A script may take long on purpose (a bulk fetch, a download): it has a limit of its own.
      const env = this.host.identity?.env ?? process.env;
      limit = UNWATCHED_TOOLS.has(name) ? 0 : SCRIPT_TOOLS.has(name) ? scriptTimeoutMs(env) : callTimeoutMs(env);
    } catch (error) {
      return errorResult((error as Error).message, json);
    }
    const key = session ?? DIRECT_SESSION;
    this.pendingPart.delete(key);
    // The tab the call works on: a dialog there holds the call, one in another tab (another
    // session's, or one this session left) is not this call's to answer.
    let callPage: Page | undefined;
    // The watchdog's listener, for a dialog that opened before the tab was known.
    let wake: (() => void) | undefined;
    // The page of the call's tab family (its tab, the popups it opened, the page that opened it)
    // that shows a dialog: a popup's alert blocks its opener's scripts as well.
    const shown = (page: Page | undefined) => (page ? this.dialogIn(page) : undefined);
    const shows = (page: Page | undefined) => shown(page) !== undefined;
    void this.currentPageOf(key)
      .then((page) => {
        callPage = page;
        if (shows(page)) wake?.();
      })
      .catch(() => {});
    // The call's script calls: once the watchdog answers, the agent moves on without them.
    const scriptCalls = new Set<ScriptCall>();
    const answered = await watchCall(
      answeredCalls.run(scriptCalls, () => this.callUnwatched(name, args, signal, session, sample, client, progress)),
      limit,
      // The person has the browser: the call waits for them by design.
      () => this.watch.paused || this.steps.running !== undefined,
      async (reason) => {
        for (const call of scriptCalls) call.answered();
        return this.host.redactor.result(
          errorResult(
            // A tab call is held by the tab it is on now (a new one), never by a dialog it left.
            await this.stuck(
              name,
              key,
              limit,
              reason,
              name === "browser_tabs" ? shown(await this.currentPageOf(key).catch(() => undefined)) : shown(callPage),
            ),
            json,
          ),
        );
      },
      // Answering the dialog may take a while (a navigation it lets go on); waiting tools wait.
      // browser_tabs new waits on no dialog of the tab it began on: it opens a tab apart from it,
      // and moves the session there only once that tab's page exists, so the tab the session is
      // on says nothing until then. The tab list it ends with does not wait on that dialog either
      // (tab-titles.ts).
      UNWATCHED_TOOLS.has(name) ||
        name === "browser_handle_dialog" ||
        (name === "browser_tabs" && args.action === "new")
        ? undefined
        : {
            open: () => shows(callPage),
            // browser_tabs select and close can leave the tab they began on: a dialog there no
            // longer holds them, only one in the tab they are on now.
            ...(name === "browser_tabs"
              ? { stillHolds: async () => shows(await this.currentPageOf(key).catch(() => undefined)) }
              : {}),
            on: (listener) => {
              wake = listener;
              const own = (page: Page) => {
                if (callPage) {
                  if (this.family(page, callPage)) listener();
                  return;
                }
                // The call began before its tab existed (the first call launches the browser and
                // opens it): the tab is the current one now, when the dialog shows.
                void this.currentPageOf(key)
                  .then((now) => {
                    callPage ??= now;
                    if (callPage && this.family(page, callPage)) listener();
                  })
                  .catch(() => {});
              };
              this.dialogListeners.add(own);
              return () => this.dialogListeners.delete(own);
            },
          },
    );
    return answered;
  }

  /**
   * Points `backend` at the tab of its current tab's family that shows a dialog, when that is
   * another tab: upstream answers the dialog of the current tab only, and a popup's dialog would
   * otherwise stay open while the opener waits on it. Returns the note for the result: the
   * session works in that tab from then on, and the note says how to go back.
   */
  private toDialogTab(backend: Parameters<typeof backendContext>[0]): string | undefined {
    const ctx = backendContext(backend);
    const page = ctx?.currentTab()?.page;
    const shown = page ? this.dialogIn(page) : undefined;
    if (!ctx || !shown || shown === page) return undefined;
    const tabs = ctx.tabs();
    const to = tabs.findIndex((t) => t.page === shown);
    const from = tabs.findIndex((t) => t.page === page);
    if (to < 0) return undefined;
    ctx._setCurrentTab(tabs[to]!);
    return `The dialog showed in tab ${to}, ${shown.isClosed() ? "a popup" : `a popup (${shown.url()})`} of the tab this session was on, or the tab that opened it, so it was answered there and this session now works in tab ${to}.${from >= 0 ? ` browser_tabs select ${from} goes back to tab ${from}.` : ""}`;
  }

  /** The modal state of a dialog in another page of `page`'s tab family, which holds `page`'s scripts. */
  private heldModal(page: Page | undefined): string[] | undefined {
    const shown = page ? this.dialogIn(page) : undefined;
    if (!shown || shown === page) return undefined;
    return heldLines({ url: shown.url(), dialogs: this.openDialogs.get(shown) ?? [] }, false);
  }

  /**
   * The first page of `page`'s tab family that shows a dialog, if any. A popup and its opener
   * share a renderer, so a dialog in one holds every script in the other: the field read, the
   * person's-input check and the recording screenshot skip them all alike.
   */
  private dialogIn(page: Page): Page | undefined {
    if ((this.openDialogs.get(page) ?? []).length) return page;
    for (const p of this.dialogPages) if (!p.isClosed() && this.family(p, page)) return p;
    return undefined;
  }

  /**
   * The storage guard's read after a call (`storage-guard.ts`). A dialog holds the scripts of the
   * pages that share its renderer, the read of their web storage with them: the read ends once a
   * dialog that holds the page shows (`holdsScripts`), now or while it reads, instead of running
   * out its time. Any other dialog leaves the read to go on, as with no dialog.
   */
  private async refreshStorage(context: BrowserContext, page: Page | undefined): Promise<StorageSeen> {
    if (!page || page.isClosed()) return await this.host.storage.refresh(context, page);
    let listener: ((p: Page) => void) | undefined;
    const held = new Promise<void>((resolve) => {
      listener = (p) => {
        void this.holdsScripts(p, page).then((holds) => holds && resolve());
      };
      this.dialogListeners.add(listener);
      for (const p of this.dialogPages) if (!p.isClosed()) listener(p);
    });
    try {
      return await this.host.storage.refresh(context, page, held);
    } finally {
      if (listener) this.dialogListeners.delete(listener);
    }
  }

  /**
   * A wait for a dialog in `page`'s tab family (`tab-titles.ts`): at once when one shows now.
   * `others`: only a dialog of another page of the family counts, not one of `page` itself.
   */
  private familyDialog(page: Page, others = false): FamilyDialogWait {
    const counts = (p: Page) => this.family(p, page) && !(others && p === page);
    const now = others
      ? [...this.dialogPages].some((p) => !p.isClosed() && counts(p))
      : this.dialogIn(page) !== undefined;
    if (now) return { shown: Promise.resolve(), stop: () => {} };
    let listener: ((p: Page) => void) | undefined;
    const shown = new Promise<void>((resolve) => {
      listener = (p) => {
        if (counts(p)) resolve();
      };
      this.dialogListeners.add(listener);
    });
    return { shown, stop: () => listener && this.dialogListeners.delete(listener) };
  }

  /**
   * Whether a dialog in `shown` surely holds the scripts of `page`, in a Chromium browser: every
   * frame of `shown` is of `page`'s origin by its URL, so whichever opened the dialog is too (a
   * frame of another site, or a blank one whose origin the URL does not say, rules it out), and
   * `shown` is `page`, or a page of its tab family still in its browsing context group, every
   * opener on the way to the family's first page still reachable (COOP or `noopener` give a popup a
   * group, and a renderer, of its own). Then the two share a renderer. Anything it cannot tell is
   * not held: the read runs as with no dialog. Another engine's renderers are not Chrome's, so a
   * dialog there never ends the read.
   */
  private async holdsScripts(shown: Page, page: Page): Promise<boolean> {
    if (!this.chromiumPages.has(page) || shown.isClosed()) return false;
    const origin = originOf(page.url());
    if (origin === undefined || !allFramesOf(shown, origin)) return false;
    if (shown === page) return true;
    if (!this.family(shown, page)) return false;
    for (const end of [shown, page]) {
      let at = end;
      for (let i = 0; i < 16; i++) {
        const up = this.openerOf.get(at);
        if (!up) break;
        if (!(await reachesOpener(at))) return false;
        at = up;
      }
    }
    return true;
  }

  /** Whether two pages share a first opener: a tab and the popups opened from it, at any depth. */
  private family(a: Page, b: Page): boolean {
    const root = (p: Page) => {
      let at = p;
      for (let i = 0; i < 16; i++) {
        const up = this.openerOf.get(at);
        if (!up) break;
        at = up;
      }
      return at;
    };
    return a === b || root(a) === root(b);
  }

  /** What the call watchdog answers for a call of `key` that ran over `limit`. */
  private async stuck(
    name: string,
    key: string,
    limit: number,
    reason: "limit" | "dialog",
    shown: Page | undefined,
  ): Promise<string> {
    let timer: NodeJS.Timeout | undefined;
    const page =
      shown ??
      (await Promise.race([
        this.currentPageOf(key).catch(() => undefined),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), 500);
        }),
      ]));
    clearTimeout(timer);
    let url: string | undefined;
    try {
      url = page && !page.isClosed() ? page.url() : undefined;
    } catch {
      url = undefined;
    }
    return stuckMessage({
      tool: name,
      limitMs: limit,
      pending: this.pendingPart.get(key) ?? `${name} itself`,
      ...(url ? { url } : {}),
      dialogs: page ? (this.openDialogs.get(page) ?? []) : [],
      reason,
    });
  }

  private async callUnwatched(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    session?: string,
    sample?: Sampler,
    client?: string,
    progress?: Progress,
  ): Promise<ToolResult> {
    if (client && session) this.clients.set(session, client);
    const started = performance.now();
    const at = Date.now();
    const trace: GateTrace = {};
    // The vault's values join the redactor before anything this call returns can show one.
    await this.host.vaultRedaction?.refresh();
    // The arguments as the agent wrote them, masks and all: what the live view's timeline shows.
    const shown = args;
    let refused: string | undefined;
    try {
      args = withUrlsRestored(args, this.host.redactor);
    } catch (error) {
      refused = (error as Error).message;
    }
    refused ??= this.refusePolicy(name, args);
    if (refused)
      return this.noteStep(
        name,
        shown,
        session,
        at,
        started,
        trace,
        this.host.redactor.result(errorResult(refused, !!(args._meta as { json?: boolean } | undefined)?.json)),
      );
    let result = await this.callLive(name, args, signal, session, sample, progress, trace);
    this.pendingPart.set(session ?? DIRECT_SESSION, "the checks turno runs on the page after the call");
    // Every page snapshot leaves compact; browser_read returns its part as it was asked for.
    if (this.host.snapshotForm !== "full" && name !== "browser_read") result = compactResult(result);
    if (this.host.snapshotForm === "delta") {
      // A failed call may have changed the page all the same: the next action answers whole.
      if (result.isError) this.deltas.forget(session ?? DIRECT_SESSION);
      else result = this.withChanges(session, name, args, result);
    }
    if (this.touchesBrowser(name)) {
      // A person step is the person's time, not the agent's run.
      if (name === HUMAN_STEP_TOOL) this.runs.reset();
      else this.runs.call();
      const json = !!(args._meta as { json?: boolean } | undefined)?.json;
      result = await this.afterCall(name, args, result, session, started);
      result = await this.afterPolicy(result, session, started, json);
      // After the policy: a call it turns into an error (the passkey page went to a host it does
      // not allow) still says how the passkey prompt went.
      const notes = (await this.current?.catch(() => undefined))?.passkeys?.takeNotes() ?? [];
      result = withPasskeyNotes(result, notes, json);
      const framesNote = this.takeSilentFramesNote(await this.currentPageOf(session ?? DIRECT_SESSION));
      if (framesNote) result = withTrailer(result, "Frames", framesNote, "frames", json);
      if (this.exitNote) {
        result = withTrailer(result, "Proxy", this.exitNote, "proxy", json);
        this.exitNote = undefined;
      }
      if (this.readModeNote) {
        result = withTrailer(result, "Read mode", this.readModeNote, "readMode", json);
        this.readModeNote = undefined;
      }
      if (this.host.turno.has("browser_batch") && !this.refusePolicy("browser_batch", {})) {
        // A reader the server lists and the policy allows, for the hint's example.
        const reader = () =>
          (["browser_find", "browser_evaluate"] as const).find(
            (t) => (this.host.stockSchemas.has(t) || this.host.turno.has(t)) && !this.refusePolicy(t, {}),
          );
        const hint = this.batchHints.after(session ?? DIRECT_SESSION, name, !result.isError, reader);
        if (hint) result = withTrailer(result, "Hint", hint, "hint", json);
      }
    }
    const unread = this.host.vaultRedaction?.problem;
    if (unread)
      result = withTrailer(
        result,
        "Vault",
        `The identity's vault values could not be read (${unread}), so this result may show one. Tell the person; turno reads them again on a later call.`,
        "vault",
        !!(args._meta as { json?: boolean } | undefined)?.json,
      );
    // Every result and error of this server leaves through the redactor.
    return this.noteStep(name, shown, session, at, started, trace, this.host.redactor.result(result));
  }

  /** A browser call's line in the live view's timeline, from its redacted result. */
  private noteStep(
    name: string,
    args: Record<string, unknown>,
    session: string | undefined,
    at: number,
    started: number,
    trace: GateTrace,
    result: ToolResult,
  ): ToolResult {
    const live = this.host.live;
    if (!live || !this.touchesBrowser(name)) return result;
    const key = session ?? DIRECT_SESSION;
    const client = this.clients.get(key) ?? this.clientInfo?.clientName;
    const ms = performance.now() - started;
    live.timeline.call({
      // When it ended: a call held for the person lands after the hand-back, in order.
      at: at + ms,
      ms,
      session: key,
      agent: client ? agentName(client) : "",
      tool: name,
      args,
      result,
      readOnly: this.readsOnly(name),
      ...(trace.held ? { held: trace.held } : {}),
    });
    return result;
  }

  /** Why a call is refused before it runs: a capability left out, or the identity's policy (`policy.ts`). */
  private refusePolicy(name: string, args: Record<string, unknown>): string | undefined {
    const { policy, identity } = this.host;
    // A tool of a capability left out (in attach mode, the ones that act on the whole browser).
    const off = this.host.offTools.get(name);
    if (off) return off;
    // A URL that runs code is no navigation; a data: document only with a policy (`agent-code.ts`).
    const code = codeUrlRefusal(name, args, disabledTools(policy).has("browser_evaluate"));
    if (code) return code;
    // With or without a policy: no file argument reaches turno's own folders.
    const file = privateFileRefusal(name, args, this.info().cwd, identity?.env ?? process.env);
    if (file) return file;
    if (!policy || !identity) return undefined;
    return policyRefusal({ id: identity.id, policy }, name, args);
  }

  /**
   * After a browser call: a navigation the domain check stopped during the call makes the call
   * an error that names the host and the allowed list; one that happened between calls (a page's
   * own timer) is told in a last section of this result.
   */
  private async afterPolicy(
    result: ToolResult,
    session: string | undefined,
    started: number,
    json: boolean,
  ): Promise<ToolResult> {
    const running = await this.current?.catch(() => undefined);
    const guard = running?.guard;
    const { policy, identity } = this.host;
    if (!guard || !policy || !identity) return result;
    await guard.settled();
    const seen = guard.take();
    if (!seen.length) return result;
    const targets = [...new Set(seen.map((v) => v.target))].join(", ");
    const page = await this.currentPageOf(session ?? DIRECT_SESSION);
    const where = page ? ` The tab is on ${page.url()} now.` : "";
    const message = `${blockedMessage(identity.id, targets, policy)}${where}`;
    if (seen.some((v) => v.at >= started)) return errorResult(message, json);
    return withTrailer(result, "Policy", `Before this call: ${message}`, "policy", json);
  }

  /**
   * After a browser call, before the redactor: the sensitive fields of the tab it ended on are
   * read unless a snapshot of the call read them (the values join the redactor, whoever typed
   * them), credentials leave a network tool's output, and a challenge page is pointed out.
   */
  private async afterCall(
    name: string,
    args: Record<string, unknown>,
    result: ToolResult,
    session: string | undefined,
    started: number,
  ): Promise<ToolResult> {
    const json = !!(args._meta as { json?: boolean } | undefined)?.json;
    const page = await this.currentPageOf(session ?? DIRECT_SESSION);
    if (NETWORK_TOOLS.has(name)) result = redactNetworkResult(result);
    if (!page) return result;
    if ((this.fieldsRead.get(page) ?? -1) < started) await this.readFields(page);
    const check = this.challenges.get(page);
    if (!check) return result;
    this.challenges.delete(page);
    let timer: NodeJS.Timeout | undefined;
    const event = await Promise.race([
      check,
      new Promise<undefined>((r) => {
        timer = setTimeout(() => r(undefined), CHALLENGE_WAIT_MS);
      }),
    ]).finally(() => clearTimeout(timer));
    if (!event) return result;
    // A session that ended is the agent's to sign in again: no person step cue, no notification.
    // A code page is a sign-in step, not a captcha: the person step that answers it is a plain one.
    if (event.kind !== "signed-out" && event.kind !== "code") this.challengeUrls.set(page, page.url());
    const identity = this.host.identity;
    const codeInVault =
      event.kind === "code" &&
      identity !== undefined &&
      vaultAnswersCode(
        event,
        vaultTotpHosts(identity.id, identity.env),
        this.host.policy?.disabled?.includes("totp") === true,
      );
    const helper = event.kind === "code" && identity !== undefined ? codeHelperState(identity.env) : { set: false };
    const codeByHelper =
      event.kind === "code" &&
      identity !== undefined &&
      !codeInVault &&
      helperAnswersCode(
        event,
        vaultHostsWithoutTotp(identity.id, identity.env),
        this.host.policy?.disabled?.includes("totp") === true,
        helper.set,
      );
    const codeBy = codeInVault ? "vault" : codeByHelper ? "helper" : undefined;
    // A helper that cannot be used is said where the page's way changes: to the agent and the person.
    const helperProblem = codeBy === undefined ? helper.problem : undefined;
    if (needsPerson(event.kind, this.host.solver !== undefined, codeBy !== undefined))
      this.notify(
        "a person may be needed",
        `${event.site} ${CHALLENGE_SHOWS[event.kind]}.${helperProblem ? ` ${helperProblemNote(helperProblem)}` : ""}`,
      );
    return withTrailer(
      result,
      "Challenge",
      challengeNote(event, this.host.solver, codeBy, helperProblem),
      "challenge",
      json,
    );
  }

  /** Values of a page's sensitive fields join the redactor, shown as `[sensitive field]`. */
  /** Child frames that did not answer during a snapshot of `page`, for that session's result. */
  private noteSilentFrames(page: Page, frames: readonly Frame[]): void {
    const names = this.silentFrames.get(page) ?? new Set<string>();
    for (const f of frames) names.add(frameName(f));
    this.silentFrames.set(page, names);
    page.once("close", () => this.silentFrames.delete(page));
  }

  /** The note for the silent frames seen on `page` since the last one, once. */
  private takeSilentFramesNote(page: Page | undefined): string | undefined {
    const names = page ? this.silentFrames.get(page) : undefined;
    if (!page || !names?.size) return undefined;
    this.silentFrames.delete(page);
    const list = [...names].slice(0, 5).map((n) => `- ${n}`);
    // Only what turno saw: a frame busy for a while and one that never answers look the same here.
    return `A frame on this page did not answer within ${FRAME_ANSWER_MS / 1000} s, so its content is left out of the snapshot and its fields are not read:\n${list.join("\n")}`;
  }

  /** `before`: read before the call acted, so the read after it still runs. */
  private noteFields(page: Page, fields: readonly PageField[], before = false): void {
    if (!before) this.fieldsRead.set(page, performance.now());
    for (const f of fields)
      this.host.redactor.addField(f.value, SENSITIVE_MARK, f.kind === "one-time code" ? FIELD_CODE_MS : undefined);
  }

  private async readFields(page: Page, before = false): Promise<void> {
    // Behind an open dialog the read would wait until someone answers it; the next call reads them.
    if (page.isClosed() || this.dialogIn(page)) return;
    // A dialog that opens while the read is on its way holds it the same way: it ends the read.
    let stop: ((p: Page) => void) | undefined;
    const fields = await Promise.race([
      sensitiveFields(page).catch(() => []),
      new Promise<undefined>((resolve) => {
        stop = (p) => {
          if (this.family(p, page)) resolve(undefined);
        };
        this.dialogListeners.add(stop);
      }),
    ]).finally(() => {
      if (stop) this.dialogListeners.delete(stop);
    });
    if (fields) this.noteFields(page, fields, before);
  }

  /**
   * With a proxy in use (the identity's, the server's own or the system's), looks up where it
   * exits, in the background, and keeps what does not match the identity's time zone or locale
   * for the next result and the server's log. A PAC file or auto discovery is not resolved, so
   * those are not checked.
   */
  private checkExit(
    identity: IdentityRef,
    launched: LaunchedBrowser,
    config: McpConfig,
    settings: IdentitySettings | undefined,
    effective: EffectiveSettings,
  ): void {
    const own = config.browser.launchOptions.proxy as ExitProxy | undefined;
    const system = effective.proxy.origin.from === "auto" && effective.proxy.value ? cachedSystemProxy() : undefined;
    const proxy = launched.proxy ?? own ?? (system?.server ? { server: system.server } : undefined);
    if (!proxy) return;
    const locale = typeof effective.locale.value === "string" ? effective.locale.value : settings?.languages?.[0];
    void checkExit(identity, proxy, {
      timezone: settings?.timezone ?? systemTimezone(),
      ...(locale ? { locale } : {}),
    }).then((problems) => {
      if (!problems.length) return;
      const note = `Sites see this browser's proxy address; ${problems.join("; ")}. A site can read the difference.`;
      process.stderr.write(`turno-browser-mcp: ${note}\n`);
      this.exitNote = note;
    });
  }

  /**
   * Chains the redactor into upstream's own (`redactSecrets`), which every text result, written
   * file (a snapshot or a network request saved with `filename`) and session log line passes
   * through, and, while a network tool runs, the credential rules of `network-redact.ts`; while
   * browser_storage_state runs, the file it writes has its session values masked.
   *
   * Every stock call of the backend (a batch step, an act step and a shared view's call too)
   * then reads the browser's cookies and the page's web storage, so their session values join the
   * redactor before the result leaves (`storage-guard.ts`); the storage tools' own lines are
   * masked, and a mask in a storage write stands for the value it hides.
   */
  private hookUpstream(
    backend: BrowserBackendInstance,
    browserContext: BrowserContext,
    engine: LaunchedBrowser["engine"],
  ): void {
    const context = backendContext(backend);
    if (!context || typeof context.redactSecrets !== "function") return;
    const own = context.redactSecrets.bind(context);
    let network = 0;
    let state = 0;
    context.redactSecrets = (text) => {
      let out = own(text);
      if (network) out = redactNetworkText(out);
      if (state) out = maskStorageStateText(out);
      return this.host.redactor.text(out);
    };
    const storage = this.host.storage;
    storage.patchRestore(browserContext);
    // Requests whose response body has ended, or that failed: a body not in here is still arriving.
    const finished = finishedRequests(browserContext);
    const page = () => context.currentTab()?.page;
    // The adaptive wait after an action (`action-wait.ts`) needs patchright's utility world:
    // Camoufox runs on stock Playwright and Lightpanda has no rendering, so they keep upstream's.
    const adaptive = engine !== "camoufox" && engine !== "lightpanda";
    // How each wait after an action ended, per page, for the call that ran it (`turno.wait`).
    const waits = new WeakMap<object, SettleReport[]>();
    const call = backend.callTool.bind(backend);
    backend.callTool = async (name, args, signal) => {
      for (const tab of context.tabs()) {
        installFamilyTitleRace(tab, (p) => this.familyDialog(p));
        if (adaptive)
          installAdaptiveWait(
            tab,
            (report) => {
              const list = waits.get(tab.page);
              if (list) list.push(report);
              else waits.set(tab.page, [report]);
            },
            () => this.dialogIn(tab.page) !== undefined,
          );
      }
      const json = !!(args._meta as { json?: boolean } | undefined)?.json;
      const acting = context.currentTab()?.page;
      if (acting) waits.delete(acting);
      const counted = NETWORK_TOOLS.has(name);
      const saving = name === "browser_storage_state";
      let callArgs = args;
      if (STORAGE_WRITE_TOOLS.has(name)) {
        const unmasked = await storage.unmaskWrite(name, args, browserContext, page());
        if ("error" in unmasked)
          return errorResult(unmasked.error, !!(args._meta as { json?: boolean } | undefined)?.json);
        callArgs = unmasked.args;
      }
      if (name === "browser_network_request") {
        const missing =
          (await missingResponse(context.currentTab(), args)) ??
          (await unreadableBody(context.currentTab(), args, finished));
        if (missing) return errorResult(missing, json);
      }
      // A file the call writes is redacted as it is written: the values must be known before.
      if (saving || typeof args.filename === "string") await this.refreshStorage(browserContext, page());
      if (counted) network++;
      if (saving) state++;
      let result: ToolResult;
      try {
        result = await call(name, callArgs, signal);
      } finally {
        if (counted) network--;
        if (saving) state--;
      }
      const seen = await this.refreshStorage(browserContext, page());
      if (!seen.complete && SCRIPT_TOOLS.has(name)) return unreadScriptResult(name, result, json);
      const masked = storage.maskResult(name, result, seen);
      const reports = acting ? waits.get(acting) : undefined;
      if (acting) waits.delete(acting);
      // In JSON, how the wait after the action ended: its time, outcome and requests (`action-wait.ts`).
      if (!json || !reports?.length) return masked;
      return withNote(masked, waitNote(reports), true, "wait", reports.length === 1 ? reports[0] : reports);
    };
  }

  /**
   * Typing into a password or one-time code field is the person's or the vault's: the call is
   * refused, unless the text was read from the secret store (a flow replay's `keychain:` value).
   */
  private async refuseSensitive(
    name: string,
    args: Record<string, unknown>,
    page: Page | undefined,
    options: { fromSecretStore?: boolean },
    session: string,
  ): Promise<string | undefined> {
    if (!page) return undefined;
    if (name === "browser_click") return await this.refuseLastClick(args, page);
    // A flow's value from the secret store goes nowhere code of the agent may reach, as browser_login's.
    if (options.fromSecretStore) {
      // Its sites count as filled from now on (`AgentCode.filled`), before anything can await.
      this.host.agentCode.filled(page);
      return await this.host.agentCode.refusal(page, `${name} with a value from the secret store`, session);
    }
    if (!TYPING_TOOLS.has(name)) return undefined;
    const kind = await typesIntoSensitive(page, name, args).catch(() => undefined);
    return kind ? sensitiveRefusal(name, kind) : undefined;
  }

  /** A click that buys, sends, publishes or deletes is left to the person (`last-click.ts`). */
  private async refuseLastClick(args: Record<string, unknown>, page: Page): Promise<string | undefined> {
    const running = await this.current?.catch(() => undefined);
    if (!running?.lastClick || typeof args.target !== "string") return undefined;
    const click = await this.lastClickOf(page, args.target);
    if (!click) return undefined;
    return lastClickRefusal({
      click,
      target: args.target,
      ...(typeof args.element === "string" ? { element: args.element } : {}),
      identity: this.host.identity?.id,
    });
  }

  private async lastClickOf(page: Page, target: string): Promise<LastClick | undefined> {
    const read = await clickTargetOf(page, target);
    return read ? classifyClick(read) : undefined;
  }

  /** A notification of the system, when they are on (`notify.ts`): "turno · shop: <what>". */
  private notify(what: string, body: string): void {
    this.notifier?.send({ title: `turno · ${this.host.identity?.id ?? "browser"}: ${what}`, body });
  }

  /** True when a call needs the browser, so a pause holds it. */
  private touchesBrowser(name: string): boolean {
    const tool = this.host.turno.get(name);
    return tool ? tool.browser !== false : true;
  }

  /**
   * A call through the pause gate (`live.ts`): it runs at once unless the user paused the agent
   * (the live view) or a person step holds the browser; then it waits, and on resume it runs, or
   * returns an error with a fresh snapshot when the browser changed and the call does more than
   * read. A person step itself is not counted as a call in flight: it waits for those.
   *
   * A browser call's result also says how a page's passkey prompt went (`passkey.ts`), once: the
   * call that was running when the prompt started waits for the person's step to end first.
   */
  private async callLive(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal | undefined,
    session: string | undefined,
    sample?: Sampler,
    progress?: Progress,
    trace: GateTrace = {},
  ): Promise<ToolResult> {
    if (!this.touchesBrowser(name)) return await this.callAny(name, args, signal, session, sample, progress);
    return await this.callGated(name, args, signal, session, sample, progress, trace);
  }

  private async callGated(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal | undefined,
    session: string | undefined,
    sample?: Sampler,
    progress?: Progress,
    trace: GateTrace = {},
  ): Promise<ToolResult> {
    const watch = this.watch;
    const step = name === HUMAN_STEP_TOOL;
    const json = !!(args._meta as { json?: boolean } | undefined)?.json;
    const key = session ?? DIRECT_SESSION;
    // A step call while a step is open (to wait for it, or to be told one is open) is not held
    // behind the step it is about.
    if (step && (this.steps.running || (args.continue !== undefined && args.continue !== false)))
      return await this.callAny(name, args, signal, session, sample, progress);
    // The person typing, clicking or scrolling in the agent's window since its last call takes
    // the controls: this call waits until they stop (`page-activity.ts`).
    if (!step) {
      this.pendingPart.set(key, "the check for the person's own input in the window, before the call");
      await this.collision(key);
    }
    this.pendingPart.delete(key);
    const outcome = await watch.gate.wait(watch.waitMs, signal);
    if (outcome.kind === "timeout")
      return errorResult(
        outcome.auto
          ? stillUsingMessage(name, outcome.pausedMs, outcome.by)
          : timeoutMessage(this.host.identity?.id ?? "", name, outcome.pausedMs, outcome.by, watch.waitMs),
        json,
      );
    if (outcome.kind === "aborted") return errorResult(`${name} was cancelled while the user had the browser`, json);
    const client = this.clients.get(key) ?? this.clientInfo?.clientName;
    const begun = step
      ? () => {}
      : watch.begin({ tool: name, args, session: key, agent: client ? agentName(client) : "" });
    const end = () => {
      begun();
      if (!step) this.agentDoneAt = Date.now();
    };
    try {
      if (outcome.kind === "open") {
        const disarm = step ? undefined : await this.armPasskeys(name, key);
        let result: ToolResult;
        try {
          result = await this.callAny(name, args, signal, session, sample, progress);
        } finally {
          disarm?.();
        }
        this.pendingPart.set(key, "the checks turno runs on the page after the call");
        const passkey = step ? undefined : (await this.current?.catch(() => undefined))?.passkeys?.running;
        const open = passkey ? this.steps.running : undefined;
        if (open) {
          // Done first: the person's step waits for the calls in flight before it shows its banner.
          end();
          // As a step call waits: one piece, then the agent continues with browser_request_human.
          const waited = await this.steps.wait(open, DEFAULT_STEP_WAIT_MS, {
            ...(signal ? { signal } : {}),
            ...(progress ? { progress: stepProgress(progress) } : {}),
          });
          if (waited.kind === "ended") return result;
          const { text, data } = stillWaiting(open, waited.elapsedMs);
          return withNote(result, text, json, "step", json ? data : text);
        }
        const paused = watch.gate.paused;
        if (!paused || step) return result;
        return withNote(result, pausedWhileRunningNote(paused.step), json);
      }
      const beforePage = watch.lastPage(key);
      const afterPage = beforePage ? await this.currentPageOf(key) : undefined;
      const after = await watch.tabStates();
      const { changed, lines } = describeChanges(
        outcome.before,
        after,
        beforePage ? watch.idOf(beforePage) : undefined,
        afterPage ? watch.idOf(afterPage) : undefined,
        outcome.inputs,
        outcome.pageInputs,
      );
      const note = {
        pausedMs: outcome.pausedMs,
        by: outcome.by,
        step: outcome.step,
        auto: outcome.auto,
        lines,
        tool: name,
        recordingFlow: this.recorderFor(session)?.recording !== undefined,
      };
      if (!changed || this.readsOnly(name)) {
        trace.held = { ran: true };
        const result = await this.callAny(name, args, signal, session, sample, progress);
        return withNote(result, resumeNote({ ...note, ran: true }), json);
      }
      trace.held = { ran: false };
      // A call that was not run is an error, so a client that reads only the outcome (a script,
      // turno browser do) does not take it for done.
      const notRun = `### Error\n${name} was not run: ${outcome.step ? "the person" : "the user"} changed the browser while you waited (below).`;
      if (!this.launched?.isOpen()) {
        const text = `${notRun}\n\n${resumeNote({ ...note, ran: false, noBrowser: true })}`;
        return errorResultOf(json ? JSON.stringify({ isError: true, error: text }, null, 2) : text);
      }
      const snapshot = await this.callAny("browser_snapshot", {}, signal, session);
      const noted = withNote(snapshot, resumeNote({ ...note, ran: false }), json);
      return { ...(json ? noted : withNote(noted, notRun, false)), isError: true };
    } finally {
      end();
      if (!step) {
        this.pendingPart.set(key, "the check for the person's own input in the window, after the call");
        await this.armActivity(key);
      }
    }
  }

  /** When the agent last had the browser: the end of its latest call (epoch ms). */
  private agentDoneAt = 0;

  /** Counts the person's input on the session's tab from now (`page-activity.ts`). */
  private async armActivity(key: string): Promise<void> {
    const running = await this.current?.catch(() => undefined);
    if (!running?.activity || !running.launched.isOpen()) return;
    await running.activity.arm(await this.currentPageOf(key)).catch(() => {});
  }

  /**
   * The person clicked, typed or scrolled in the agent's window after its last call: an
   * automatic pause, which ends once their input has stopped (`live.ts`). Not while another call
   * runs, since the agent's own input then looks the same.
   */
  private async collision(key: string): Promise<void> {
    const watch = this.watch;
    if (watch.paused || watch.inFlight > 0) return;
    const running = await this.current?.catch(() => undefined);
    const activity = running?.activity;
    if (!activity || !running.launched.isOpen()) return;
    const page = await this.currentPageOf(key);
    const after = Math.max(this.agentDoneAt, watch.gate.endedAt ?? 0) + ACTIVITY_GRACE_MS;
    const seen = await activity.since(page, after).catch(() => undefined);
    if (!seen || watch.paused || watch.inFlight > 0) return;
    if (!(await watch.pause(PAGE_INPUT_BY, false, { idleMs: this.host.idleMs ?? DEFAULT_IDLE_MS }))) return;
    const since = watch.gate.paused?.since;
    if (since === undefined) return;
    watch.gate.notePageInput(seen.count, seen.at);
    void handBackWhenIdle(watch, since, () => activity.since(page, 0));
  }

  /**
   * Wraps the credential methods of the session's current page for an action on it, so a passkey
   * prompt the action starts is seen (`passkey.ts`). Not for a call that only reads, or one that
   * leaves the page (the next document starts unwrapped). Returns what ends the action, or
   * undefined when nothing was wrapped.
   */
  private async armPasskeys(name: string, key: string): Promise<(() => void) | undefined> {
    if (this.readsOnly(name) || NO_PASSKEY_ARM.has(name)) return undefined;
    const running = await this.current?.catch(() => undefined);
    if (!running?.passkeyProbe || !running.launched.isOpen()) return undefined;
    const page = await this.currentPageOf(key);
    // Behind an open dialog the page runs no script: wrapping would wait until it is answered.
    if (!page || this.dialogIn(page)) return undefined;
    return await running.passkeyProbe.arm(page).catch(() => undefined);
  }

  /** True for a call that changes nothing on the page (a snapshot, the tab list, `browser_extract`). */
  private readsOnly(name: string): boolean {
    return (this.host.stockTypes.get(name) ?? this.host.turno.get(name)?.schema.type) === "readOnly";
  }

  /**
   * The open browser's tabs for `tabs <id>`, in `browser_tabs` order, without starting anything:
   * empty while no browser is open. In attach mode, only the agent's own tabs. A title that does
   * not come within a second (a dialog holds the page's scripts) is left empty.
   */
  async tabRows(now = Date.now()): Promise<TabRow[]> {
    const running = await this.current?.catch(() => undefined);
    if (!running || !running.launched.isOpen()) return [];
    const { governor, sharing } = running;
    const tabs = backendContext(running.backend)?.tabs() ?? [];
    const rows = tabs.map(async (tab, index): Promise<TabRow | undefined> => {
      const page = tab.page;
      if (page.isClosed() || (running.launched.userBrowser && !governor.governs(page))) return undefined;
      const parked = governor.parkedUrl(page);
      const info = sharing?.tabInfo(page);
      // The same URL mask as every other output: the URL first, so the title hides what it held.
      const url = this.host.redactor.text(parked ?? page.url());
      return {
        index,
        url,
        title: this.host.redactor.text(tab.modalStates().length ? "" : await titleWithin(page, 1000)),
        parked: parked !== undefined,
        session: info?.session ?? null,
        held: info?.held ?? false,
        idleMs: info?.usedAt == null ? null : Math.max(0, now - info.usedAt),
      };
    });
    return (await Promise.all(rows)).filter((r): r is TabRow => r !== undefined);
  }

  /** The tab a session's backend calls current now, without starting anything. */
  private async currentPageOf(key: string): Promise<Page | undefined> {
    const running = await this.current?.catch(() => undefined);
    if (!running || !running.launched.isOpen()) return undefined;
    if (!running.sharing) {
      // Attach mode: a tab of the person's that the agent has not selected is no tab of its own.
      if (running.launched.userBrowser && unchosenUserTab(running.backend, running.governor, this.chosenUserTabs))
        return undefined;
      return backendContext(running.backend)?.currentTab()?.page;
    }
    const view = await running.sharing.view(key).catch(() => undefined);
    const page = view ? running.sharing.tabView(view).current() : undefined;
    // A new session's backend calls current a tab another session works in: not its tab yet.
    return page && running.sharing.othersPage(key, page) ? undefined : page;
  }

  private async callAny(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    session?: string,
    sample?: Sampler,
    progress?: Progress,
  ): Promise<ToolResult> {
    const tool = this.host.turno.get(name);
    if (!tool) return await this.callStock(name, args, signal, {}, session);
    const json = !!(args._meta as { json?: boolean } | undefined)?.json;
    // A batch is refused up front when one of its steps would be, before the browser launches.
    const steps =
      name === "browser_batch" && Array.isArray(args.actions)
        ? (args.actions as { tool?: unknown; arguments?: unknown }[])
        : [];
    // A step's arguments are in `arguments`, as the batch schema names them (batch.ts).
    for (const step of [{ tool: name, arguments: {} }, ...steps]) {
      if (typeof step?.tool !== "string") continue;
      const stepArgs =
        typeof step.arguments === "object" && step.arguments !== null && !Array.isArray(step.arguments)
          ? (step.arguments as Record<string, unknown>)
          : {};
      const refusal =
        this.host.engine.refuse?.(step.tool, this.host.identity) ?? this.refusePolicy(step.tool, stepArgs);
      if (refusal) return errorResult(refusal, json);
    }
    const parsed = parseArguments(tool, args);
    if ("error" in parsed) return errorResult(parsed.error, json);
    const clientInfo = this.info();
    let browserContext: LaunchedBrowser["context"] | undefined;
    let stock: StockAccess | undefined;
    // What the tool's stock steps report once, for its result.
    const reports = new StepReports();
    const reportOptions = () => {
      let current: string | undefined;
      try {
        current = stock?.currentPage()?.url();
      } catch {
        // A pinned page that went away: no current tab to name.
      }
      return { json, mask: (text: string) => this.host.redactor.text(text), current };
    };
    let endCall: (() => void) | undefined;
    let shared: { sharing: TabSharing; view: SessionView; key: string; call: number } | undefined;
    let recording: Recording | undefined;
    let engine: string | undefined;
    let input: HumanInput | undefined;
    let human: ((params: Record<string, unknown>) => Promise<ToolResult>) | undefined;
    let devtools: (() => string | undefined) | undefined;
    let authenticators: VaultAuthenticators | undefined;
    let unchosenNow: (() => { page: Page; index: number } | undefined) | undefined;
    // The session's view, for a script tool's checks on its current page (`refuseScript`).
    let scriptView: SessionView | undefined;
    if (tool.browser !== false) {
      const running = await this.browser();
      // Attach mode: a turno tool acts on the current page (browser_login fills it, a captcha is
      // solved in it), so it too waits until the agent selects a person's tab it works in.
      const unchosen = running.launched.userBrowser
        ? refuseUnchosenUserTab(name, running.backend, running.governor, this.chosenUserTabs)
        : undefined;
      if (unchosen) return errorResult(unchosen, json);
      devtools = () => [...running.devtools][0];
      authenticators = running.authenticators;
      engine = running.launched.engine;
      input = running.input;
      endCall = running.idle?.begin();
      browserContext = running.launched.context;
      let view: SessionView = { backend: running.backend, config: running.config };
      if (running.sharing) {
        // The tool works in the session's own tab, locked like a stock call's.
        const key = session ?? DIRECT_SESSION;
        const call = running.sharing.locks.begin(key, name);
        try {
          view = await running.sharing.view(key);
          const refused = await running.sharing.before(key, call, name, {}, view, signal);
          if (refused) {
            running.sharing.locks.end(key, call);
            endCall?.();
            return errorResult(refused, json);
          }
        } catch (error) {
          running.sharing.locks.end(key, call);
          endCall?.();
          throw error;
        }
        shared = { sharing: running.sharing, view, key, call };
      }
      const { backend, governor } = running;
      scriptView = view;
      const unchosenTab = () => unchosenUserTab(backend, governor, this.chosenUserTabs);
      if (running.launched.userBrowser) unchosenNow = unchosenTab;
      stock = this.stockAccess(
        view,
        signal,
        session,
        unchosenNow ? () => unchosenTab() !== undefined : undefined,
        shared?.call,
        reports,
      );
      recording = running.recording;
      if (name === HUMAN_STEP_TOOL) {
        const access = stock;
        human = (params) => this.requestHuman(running, access, params, json, session, signal, progress);
      }
    }
    const recorder = this.recorderFor(session);
    const secretHook = this.secretHook(recording);
    const script: ScriptScope = { calls: [] };
    try {
      const scriptRefused = scriptView ? await this.refuseScript(name, scriptView.backend, script, signal) : undefined;
      if (scriptRefused) return errorResult(scriptRefused, json);
      await recording?.beforeCall();
      const context = {
        config: this.host.config,
        clientInfo,
        ...(browserContext ? { browserContext } : {}),
        ...(stock ? { stock } : {}),
        ...(signal ? { signal } : {}),
        ...(session ? { session } : {}),
        ...(recorder ? { recorder } : {}),
        ...(this.host.identity
          ? {
              typeSecret: async (page: Page | undefined, type: () => Promise<ToolResult>) => {
                if (!page) return errorResult("there is no page to type the value into", json);
                // Pinned first: the value goes into this page, the one held, or nowhere.
                const pin = pinPage(page, "the step");
                try {
                  // Held whether or not anything records: a script tool is refused there as on a
                  // page browser_login filled.
                  this.host.guard.mark(page);
                  await secretHook?.(page);
                  return await pinned.run(pin, type);
                } finally {
                  pin.release();
                }
              },
            }
          : {}),
        ...(sample ? { sample } : {}),
        ...(engine ? { engine } : {}),
        ...(this.host.providers ? { providers: this.host.providers } : {}),
        ...(this.host.actFallback ? { actFallback: this.host.actFallback } : {}),
        ...(human ? { human } : {}),
        ...(this.host.identity
          ? {
              vault: {
                identity: this.host.identity,
                redactor: this.host.redactor,
                guard: this.host.guard,
                refuseFill: (page: Page) =>
                  this.host.agentCode.refusal(page, "browser_login", session ?? DIRECT_SESSION),
                fillStarts: () => this.host.agentCode.fillStarts(),
                ...(this.host.vaultStore ? { store: this.host.vaultStore } : {}),
                ...(secretHook ? { beforeFill: (page: Page) => secretHook(page) } : {}),
                ...(input ? { input } : {}),
                ...(this.host.policy ? { policy: this.host.policy } : {}),
                ...(devtools ? { devtools } : {}),
                ...(authenticators ? { authenticators } : {}),
                json,
              },
            }
          : {}),
      };
      const pin = script.pin;
      // The page the script runs on: the pinned one, or the current tab.
      const scriptPage = () => pin?.page ?? stock?.currentPage();
      // A script tool of turno's own runs outside beforeStock: the read before it, the same.
      if (SCRIPT_TOOLS.has(name)) {
        const page = scriptPage();
        if (page) await this.readFields(page, true);
      }
      const handled = await (pin && scriptView
        ? onPinned(pin, scriptView.backend, () => tool.handle(context, parsed.params))
        : tool.handle(context, parsed.params));
      let result = (scriptView ? await this.withheldScript(name, scriptPage(), json) : undefined) ?? handled;
      // A script may have read or set a session cookie or storage item: its value joins the
      // redactor before the result leaves, as after a stock call.
      if (SCRIPT_TOOLS.has(name) && browserContext) {
        const seen = await this.refreshStorage(browserContext, scriptPage());
        if (!seen.complete) result = unreadScriptResult(name, result, json);
      }
      if (stock) this.watch.follow(session ?? DIRECT_SESSION, stock.currentPage());
      if (name === "browser_login") {
        if (!result.isError) {
          // The method it signed in with, as teach mode keeps it: under `auto`, a site that offers
          // passkeys by the replay would sign in with one, and a submit the agent clicked after a
          // password sign-in would then run on the signed-in page.
          const method = recordedLoginMethod(result);
          await recorder?.record("browser_login", { site: parsed.params.site, ...(method ? { method } : {}) });
        }
        await recording?.afterStep({ tool: name, ok: !result.isError, screenshot: false });
      }
      // What its steps reported once (the console count, new console entries) reaches the agent.
      const reported = reports.apply(result, reportOptions());
      return unchosenNow ? this.withUserTabNote(reported, unchosenNow(), json) : reported;
    } catch (error) {
      const failed = reports.apply(errorResult(String(error), json), reportOptions());
      return unchosenNow ? this.withUserTabNote(failed, unchosenNow(), json) : failed;
    } finally {
      this.endScripts(script);
      recording?.callEnded();
      if (shared) {
        shared.sharing.after(shared.key, shared.view);
        shared.sharing.locks.end(shared.key, shared.call);
      }
      endCall?.();
    }
  }

  /**
   * A stock tool through upstream's `BrowserBackend`, wrapped by the tab governor: a parked tab
   * the call is about to use loads again first, and with `backgroundThrottling` the current tab
   * comes to the front (a tab in the background would not render, and an action on it would
   * wait for its timeout).
   */
  private async callStock(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    options: { snapshot?: boolean; fromSecretStore?: boolean; step?: boolean; outerCall?: number } = {},
    session?: string,
  ): Promise<ToolResult> {
    // A batch, a replay or an act run calls stock tools here (`step`): the policy checks each
    // step, and a replayed flow's URL marks go back as a call's do (an unknown one is an error).
    if (options.step)
      try {
        args = withUrlsRestored(args, this.host.redactor);
      } catch (error) {
        return errorResult((error as Error).message, !!(args._meta as { json?: boolean } | undefined)?.json);
      }
    const refusal = this.host.engine.refuse?.(name, this.host.identity) ?? this.refusePolicy(name, args);
    if (refusal) return errorResult(refusal, !!(args._meta as { json?: boolean } | undefined)?.json);
    const running = await this.browser();
    const { governor, tuning, idle, sharing, launched } = running;
    const json = !!(args._meta as { json?: boolean } | undefined)?.json;
    if (sharing) return await this.callShared(running, sharing, session ?? DIRECT_SESSION, name, args, signal, options);
    const endCall = idle?.begin();
    const { backend, config } = running;
    const script: ScriptScope = { calls: [] };
    const refused =
      (await this.refuseScript(name, backend, script, signal)) ??
      (launched.userBrowser
        ? (refuseUserTabClose(name, args, backend, governor) ??
          refuseUnchosenUserTab(name, backend, governor, this.chosenUserTabs))
        : undefined);
    if (refused) {
      this.endScripts(script);
      endCall?.();
      return errorResult(refused, json);
    }
    // The page this call acts on: its script's, or the one a replay step holds to type into.
    const pin = script.pin ?? activePin();
    const acting = () => (pin ? pin.page : backendContext(backend)?.currentTab()?.page);
    // Which pages hold a fill is current once their last navigations are checked.
    if (name === "browser_route") await this.host.guard.settled();
    const routeRefused = this.noteAgentCode(name, args, session ?? DIRECT_SESSION, backend);
    if (routeRefused) {
      this.endScripts(script);
      endCall?.();
      return errorResult(routeRefused, json);
    }
    const snapshot = config.snapshot ?? {};
    const mode = snapshot.mode;
    if (options.snapshot === false) config.snapshot = { ...snapshot, mode: "none" };
    governor.beginCall();
    // Only the downloads this call starts are reported in its result.
    running.attachTabs?.takeDownloads();
    let result: ToolResult;
    try {
      await governor.quiet();
      // A parked tab loads again first, so the field a call would type into is the one it reaches.
      await governor.prepare(name, args);
      // A dialog in a popup of the call's tab (or in its opener) is answered where it shows.
      const movedTo = name === "browser_handle_dialog" ? this.toDialogTab(backend) : undefined;
      const refusedField =
        refuseDuringCeremony(running, name) ??
        (await this.refuseSensitive(name, args, acting(), options, session ?? DIRECT_SESSION));
      if (refusedField) result = errorResult(refusedField, json);
      else {
        const pending = await this.beforeStock(running, session, name, args, acting());
        if (tuning.backgroundThrottling && !launched.userBrowser && name !== "browser_tabs")
          await acting()
            ?.bringToFront()
            .catch(() => {});
        const page = acting();
        const key = session ?? DIRECT_SESSION;
        await running.cursor?.begin(page, key, this.clients.get(key));
        const moved = pin ? pinRefusal(pin) : undefined;
        const refused =
          (pending?.refused ? errorResult(pending.refused, json) : undefined) ??
          (moved ? errorResult(moved, json) : undefined) ??
          (launched.engine === "lightpanda" ? undefined : await coveredBeforeCall(page, name, args, json));
        result =
          refused ??
          (await this.withCursor(running, name, page, () =>
            onPinned(pin, backend, () => backend.callTool(name, args, signal)),
          ));
        // Only a call that ran has a result to withhold.
        if (!refused) result = (await this.withheldScript(name, page, json)) ?? result;
        if (movedTo) result = withTrailer(result, "Tabs", movedTo, "tabs", json);
        if (launched.userBrowser) {
          // A select of one of the person's tabs makes it one the agent works in, before the check below.
          result = userTabSelected(name, args, backend, governor, result, json, this.chosenUserTabs);
          running.attachTabs?.update();
          // The popups the call opened are told apart first: those are the agent's.
          await governor.settled();
          result = withDownloads(result, running.attachTabs?.takeDownloads() ?? [], name, args, json);
        }
        const closed = await closedOwnTab(page, name, result);
        // Attach mode, decided once: is the tab now current one of the person's that the agent has
        // not selected? Then nothing reads it for the result, the cursor, the live view or a flow.
        const unchosen = launched.userBrowser ? unchosenUserTab(backend, governor, this.chosenUserTabs) : undefined;
        if (closed) result = await afterOwnClose(backend, args, unchosen !== undefined);
        const shown = unchosen ? undefined : backendContext(backend)?.currentTab()?.page;
        void running.cursor?.end(shown, key, result.isError === true);
        this.watch.follow(key, shown);
        if (result.isError) result = await resolveFailure(shown, name, args, result, json, this.heldModal(shown));
        await this.afterStock(running, session, name, args, pending, result, shown);
        await governor.afterCall();
        if (unchosen) {
          // The note once per tab: a browser_tabs list after it does not repeat it. A step of a
          // turno tool carries it too, but that tool may leave it out of its own result: the
          // result the agent gets marks it said (`callAny`).
          const first = this.notedUserTab !== unchosen.page;
          if (!options.step) this.notedUserTab = unchosen.page;
          result = withoutUnchosenUserTab(result, first ? unchosen.index : undefined, json, this.writtenFiles(args));
        } else this.notedUserTab = undefined;
      }
    } finally {
      this.endScripts(script);
      running.recording?.callEnded();
      endCall?.();
      governor.endCall();
      if (options.snapshot === false) config.snapshot = { ...snapshot, ...(mode === undefined ? {} : { mode }) };
    }
    return withGovernor(result, governor, json, undefined, undefined, running.memory?.take());
  }

  /**
   * A stock call with `"sharing": "tabs"`: the same steps as `callStock`, on the session's own
   * backend, after its tab is locked (`sharing.ts`). `browser_close` closes only its tabs.
   */
  private async callShared(
    running: Running,
    sharing: TabSharing,
    key: string,
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal | undefined,
    options: { snapshot?: boolean; fromSecretStore?: boolean; outerCall?: number },
  ): Promise<ToolResult> {
    const { governor, tuning, idle } = running;
    const json = !!(args._meta as { json?: boolean } | undefined)?.json;
    // Counted first, so the session is active (and its backend kept) from the first await on.
    const call = sharing.locks.begin(key, name);
    const endCall = idle?.begin();
    governor.beginCall();
    let view: SessionView | undefined;
    let result: ToolResult;
    let restore: (() => void) | undefined;
    const script: ScriptScope = { calls: [] };
    try {
      await governor.quiet();
      view = await sharing.view(key);
      const { backend, config } = view;
      const refused =
        name === "browser_close"
          ? undefined
          : await sharing.before(key, options.outerCall ?? call, name, args, view, signal);
      if (refused) result = errorResult(refused, json);
      else if (name === "browser_close") result = await sharing.close(key);
      else {
        // A batch step runs now: an ended session's close lets it end first (`closeEnded`).
        if (options.outerCall !== undefined) sharing.stepStarted(call);
        let why = await this.refuseScript(name, backend, script, signal);
        // The page this call acts on: its script's, or the one a replay step holds to type into.
        const pin = script.pin ?? activePin();
        // Which pages hold a fill is current once their last navigations are checked.
        if (!why && name === "browser_route") await this.host.guard.settled();
        why ??= this.noteAgentCode(name, args, key, backend);
        if (why) result = errorResult(why, json);
        else {
          const snapshot = config.snapshot ?? {};
          const mode = snapshot.mode;
          if (options.snapshot === false) {
            config.snapshot = { ...snapshot, mode: "none" };
            restore = () => {
              config.snapshot = { ...snapshot, ...(mode === undefined ? {} : { mode }) };
            };
          }
          // A dialog in a popup of the session's tab (or in its opener) is answered where it shows.
          const movedTo = name === "browser_handle_dialog" ? this.toDialogTab(backend) : undefined;
          const tabs = sharing.tabView(view);
          const acting = () => (pin ? pin.page : tabs.current());
          await governor.prepare(name, args, tabs);
          const refusedField =
            refuseDuringCeremony(running, name) ?? (await this.refuseSensitive(name, args, acting(), options, key));
          if (refusedField) result = errorResult(refusedField, json);
          else {
            const pending = await this.beforeStock(running, key, name, args, acting());
            if (tuning.backgroundThrottling && name !== "browser_tabs")
              await acting()
                ?.bringToFront()
                .catch(() => {});
            const acted = acting();
            await running.cursor?.begin(acted, key, this.clients.get(key));
            const moved = pin ? pinRefusal(pin) : undefined;
            const refused =
              (pending?.refused ? errorResult(pending.refused, json) : undefined) ??
              (moved ? errorResult(moved, json) : undefined) ??
              (running.launched.engine === "lightpanda" ? undefined : await coveredBeforeCall(acted, name, args, json));
            result =
              refused ??
              (await this.withCursor(running, name, acted, () =>
                onPinned(pin, backend, () => backend.callTool(name, args, signal)),
              ));
            // Only a call that ran has a result to withhold.
            if (!refused) result = (await this.withheldScript(name, acted, json)) ?? result;
            if (movedTo) result = withTrailer(result, "Tabs", movedTo, "tabs", json);
            if (await closedOwnTab(acted, name, result)) result = await afterOwnClose(backend, args, false);
            void running.cursor?.end(tabs.current(), key);
            this.watch.follow(key, tabs.current());
            if (result.isError) {
              const page = tabs.current();
              result = await resolveFailure(page, name, args, result, json, this.heldModal(page));
            }
            await this.afterStock(running, key, name, args, pending, result, tabs.current());
            // The tab the call left current is the session's before the cap counts its tabs.
            sharing.after(key, view);
            await governor.afterCall();
          }
        }
      }
    } finally {
      this.endScripts(script);
      running.recording?.callEnded();
      if (view && name !== "browser_close") sharing.after(key, view);
      sharing.stepEnded(call);
      sharing.locks.end(key, call);
      endCall?.();
      governor.endCall(view ? sharing.tabView(view) : undefined);
      restore?.();
    }
    if (!view || name === "browser_close") return result;
    const tabs = sharing.tabView(view);
    const annotated = withGovernor(result, governor, json, key, tabs, running.memory?.take());
    const first = annotated.content[0];
    if (!first || first.type !== "text") return annotated;
    const text = sharing.annotate((first as { text: string }).text, key, view);
    return { ...annotated, content: [{ ...first, text }, ...annotated.content.slice(1)] };
  }

  /** A stock call, with the agent cursor hidden while it takes the model's screenshot. */
  private async withCursor(
    running: Running,
    name: string,
    page: Page | undefined,
    call: () => Promise<ToolResult>,
  ): Promise<ToolResult> {
    if (!running.cursor || name !== "browser_take_screenshot") return await call();
    return await running.cursor.hiddenDuring(page, call);
  }

  /**
   * Before a stock call: the flow step it may become (`recorder.ts`), and a trace stopped and
   * saved before a value goes into a secret field, as before a vault fill (`recordings.ts`).
   */
  private async beforeStock(
    running: Running,
    session: string | undefined,
    name: string,
    args: Record<string, unknown>,
    page: Page | undefined,
  ): Promise<PendingStep | undefined> {
    const { recording } = running;
    // The agent's own trace or video and turno's trace use the same Playwright tracer.
    const starts = DEVTOOLS_START.get(name);
    if (starts) await recording?.yieldToDevtools(starts);
    await recording?.beforeCall();
    // The values the fields hold now are known first: while a trace records, a value the person
    // typed since the last call, before it is traced; and before a script or the console, which
    // may return a field's value as the page opens a dialog that skips the read after the call.
    // A batch step comes here too.
    if (page && (recording || SCRIPT_TOOLS.has(name) || name === "browser_console_messages"))
      await this.readFields(page, true);
    const recorder = this.recorderFor(session);
    // A recorded flow keeps a URL's credentials masked, as the agent read them: not on disk.
    const pending = recorder?.active
      ? await recorder.capture(name, withUrlsMasked(args, this.host.redactor), page).catch(() => undefined)
      : undefined;
    const secretHook = this.secretHook(recording);
    if (secretHook && page && (name === "browser_type" || name === "browser_fill_form")) {
      const vault = await recorder?.vaultValues();
      const secrets = await secretValues(page, name, args, vault && ((v) => vault.holds(v)));
      if (secrets.length) {
        for (const v of secrets) this.host.redactor.add(v, "sensitive value");
        await secretHook(page);
      }
    }
    return pending;
  }

  /**
   * What runs before a secret goes into a page (a vault fill, a password typed, a sensitive
   * parameter of a replay), when something could show it: the page is held by the vault guard,
   * the live view stops showing it, and a recording saves its trace. Undefined when neither a
   * recording nor the live view is on.
   */
  private secretHook(recording: Recording | undefined): ((page: Page | undefined) => Promise<void>) | undefined {
    const live = this.host.live;
    if (!recording && !live) return undefined;
    return async (page) => {
      if (page) {
        this.host.guard.mark(page);
        live?.hide(page);
      }
      await recording?.pauseForSecret(page);
    };
  }

  /** After a stock call: keep the flow step when it worked, and the recording's screenshot. */
  private async afterStock(
    running: Running,
    session: string | undefined,
    name: string,
    args: Record<string, unknown>,
    pending: PendingStep | undefined,
    result: ToolResult,
    page: Page | undefined,
  ): Promise<void> {
    if (pending && !result.isError) this.recorderFor(session)?.commit(pending);
    if (name === "browser_unroute" && !result.isError)
      this.host.agentCode.routeRemoved(session ?? DIRECT_SESSION, args.pattern);
    const starts = DEVTOOLS_START.get(name);
    const stops = DEVTOOLS_STOP.get(name);
    if (starts && !result.isError) running.devtools.add(starts);
    if (starts && result.isError) running.recording?.devtoolsDone(starts);
    if (stops && !result.isError) {
      running.devtools.delete(stops);
      running.recording?.devtoolsDone(stops);
    }
    const type = this.host.stockTypes.get(name);
    if (running.recording && type !== "readOnly" && type !== "assertion")
      await running.recording.afterStep({
        tool: name,
        element: args.element ?? args.startElement,
        ok: !result.isError,
        ...(page ? { page } : {}),
        // Behind an open dialog the page paints nothing: the screenshot would wait out its 5 s.
        screenshot: !(page && this.dialogIn(page)),
      });
  }

  /**
   * Passkey prompts of this browser's pages (`passkey.ts`): a modal one hands the browser to the
   * person until it settles, when they can see Chrome's own window (headed, or attach mode, where
   * only the agent's tabs count). The probe goes in only when someone can see the browser, the rule
   * of the agent cursor's `auto`: a headless Chrome with no live view could hand no step to anyone,
   * so its pages are never wrapped. Otherwise a page is wrapped only while the agent acts on it
   * (`armPasskeys`). With the live view on, a headless Chrome still cannot show Chrome's
   * passkey window (the view shows only the page), so it tells the agent. Read mode and Camoufox are
   * left out: Lightpanda has no WebAuthn, and the probe is checked on Chrome only. A tab where
   * `browser_login` gave the vault's passkey to Chrome's virtual authenticator is the vault's
   * while it lasts, not the person's (`authenticators`).
   */
  private watchPasskeys(
    launched: LaunchedBrowser,
    governor: TabGovernor,
    locale: UiLocale,
    authenticators: VaultAuthenticators | undefined,
  ): { watch: PasskeyWatch; probe: PasskeyProbe } | undefined {
    if (launched.engine === "lightpanda" || launched.engine === "camoufox") return undefined;
    const headless = this.host.config.browser?.launchOptions?.headless === true && !launched.userBrowser;
    if (!resolveCursor("auto", { headless, live: this.host.live !== undefined, engine: launched.engine }))
      return undefined;
    const agents = (page: Page) => !launched.userBrowser || governor.governs(page);
    const strings = uiStrings(locale).passkey;
    const probe = createPasskeyProbe((report, page, frame) => {
      if (agents(page)) passkeys.report(report, page, frame);
    });
    const passkeys = new PasskeyWatch({
      pending: probe.pending,
      ...(authenticators ? { held: (page: Page) => authenticators.holds(page) } : {}),
      // Its step waits in pieces like browser_request_human's, and `continue` reaches it.
      opened: (done) => {
        this.steps.open(
          { by: "a passkey prompt", instruction: strings.instruction, timeoutMs: DEFAULT_STEP_TIMEOUT_MS },
          done.then(() => passkeyStepResult),
        );
      },
      unseen: () => (headless ? passkeyUnseenReason(this.host.identity?.id) : undefined),
      paused: () => this.watch.gate.paused !== undefined,
      handoff: async (page, settle) => {
        this.notify(strings.title.toLowerCase(), `${hostOf(page.url())}: ${strings.instruction}`);
        return await runStep(
          {
            instruction: strings.instruction,
            urlChanges: false,
            done: true,
            timeoutMs: DEFAULT_STEP_TIMEOUT_MS,
            requireHumanClick: false,
          },
          {
            page,
            watch: this.watch,
            guard: this.host.guard,
            by: "a passkey prompt",
            cue: "passkey",
            settle,
            locale,
            banner: { title: strings.title, hint: strings.hint },
            window: !headless && !launched.userBrowser,
            json: false,
            currentPage: () => (page.isClosed() ? undefined : page),
          },
        );
      },
    });
    return { watch: passkeys, probe };
  }

  /**
   * A person step on the session's current tab (`human-step.ts`). The person must be able to see
   * the browser: a Chrome window (headed, or attach mode), or the live view open on a headless one.
   */
  private async requestHuman(
    running: Running,
    stock: StockAccess,
    raw: Record<string, unknown>,
    json: boolean,
    session: string | undefined,
    signal: AbortSignal | undefined,
    progress: Progress | undefined,
  ): Promise<ToolResult> {
    const parsed = parseStepCall(raw);
    if ("error" in parsed) return errorResult(parsed.error, json);
    // A cancelled call (the agent stopped) ends the step: nobody is left to wait for it.
    const wait = async (step: OpenStep<StepResultOf>) => {
      const waited = await this.steps.wait(step, parsed.waitMs, {
        cancelOnAbort: true,
        ...(signal ? { signal } : {}),
        ...(progress ? { progress: stepProgress(progress) } : {}),
      });
      return waited.kind === "ended" ? waited.result(json) : stillWaitingResult(step, waited.elapsedMs, json);
    };
    if (parsed.kind === "continue") {
      const step = this.steps.find(parsed.step);
      if (!step)
        return errorResult(
          parsed.step === true
            ? "no person step is open (a call already returned how the last one ended)"
            : `no person step ${parsed.step} is open (it may have ended, and a call returned how)`,
          json,
        );
      return await wait(step);
    }
    const busy = this.steps.running;
    if (busy) return errorResult(stepBusyMessage(busy, Date.now() - busy.began), json);
    const { params } = parsed;
    const page = stock.currentPage();
    if (!page) return errorResult("no page is open; navigate to the page of the step first", json);
    const { launched } = running;
    const headless = this.host.config.browser?.launchOptions?.headless === true && !launched.userBrowser;
    const unseen = headless ? unseenReason(this.host.live, this.host.identity?.id) : undefined;
    // The click the person makes for a purchase, a message, a post or a deletion: the banner
    // says what it does, whatever words the agent chose.
    const click =
      params.requireHumanClick && params.target
        ? await this.lastClickOf(page, params.target).catch(() => undefined)
        : undefined;
    const said = uiStrings(running.locale).lastClick;
    // From these checks to `steps.open` below nothing awaits: a route asked for meanwhile sees the
    // step open (`noteAgentCode`), or the step sees the route; browser_run_code_unsafe waits
    // behind an open step.
    const baseURL = this.host.config.browser?.contextOptions?.baseURL;
    const routed =
      this.host.agentCode.serverCodeRefusal(HUMAN_STEP_TOOL) ??
      this.host.agentCode.bodyRouteRefusal(
        HUMAN_STEP_TOOL,
        session ?? DIRECT_SESSION,
        typeof baseURL === "string" ? baseURL : undefined,
      );
    if (routed) return errorResult(routed, json);
    const banner = click
      ? { title: said.title, hint: [said[click.kind], ...click.consequence.map((c) => `${c}.`), said.hint].join(" ") }
      : undefined;
    if (!unseen) this.notify(click ? said.title.toLowerCase() : "your turn", params.instruction);
    const hold: { step?: OpenStep<StepResultOf>; since?: number; released: boolean } = { released: false };
    // The step runs on its own: a call that stops waiting leaves it up for the next one.
    const stop = new AbortController();
    const run = runStep(params, {
      ...(banner ? { banner } : {}),
      page,
      watch: this.watch,
      guard: this.host.guard,
      session: session ?? DIRECT_SESSION,
      ...(unseen ? { unseen } : {}),
      window: !headless && !launched.userBrowser,
      json,
      signal: stop.signal,
      currentPage: () => stock.currentPage(),
      locale: running.locale,
      cue: click ? "last-click" : this.challengeUrls.get(page) === page.url() ? "captcha" : "step",
      // Said, not refused: a script of the agent counts on this page, as browser_login reads it.
      notice: (p) => this.host.agentCode.scriptCountsOn(p),
      held: (since) => {
        if (since !== undefined) hold.since = since;
      },
      released: () => {
        hold.released = true;
      },
      dialogs: (p) => {
        const shown = this.dialogIn(p);
        return shown ? { url: shown.url(), own: shown === p, dialogs: this.openDialogs.get(shown) ?? [] } : undefined;
      },
    });
    const step = this.steps.open(
      { by: HUMAN_STEP_TOOL, instruction: params.instruction, timeoutMs: params.timeoutMs },
      settledStep(params, run),
      () => stop.abort(),
    );
    if ("busy" in step) return errorResult(stepBusyMessage(step.busy, Date.now() - step.busy.began), json);
    hold.step = step;
    this.stepHold = hold;
    return await wait(step);
  }

  /**
   * After a script tool ran, whether it failed or not: the checks of `refuseScript` again, once
   * the navigations made during the call are checked. A page that came to hold filled values
   * while the script ran (a filled document coming back, here or in a tab near it) may be the one
   * that answered it, so the result, or the error, is withheld.
   */
  private async withheldScript(name: string, page: Page | undefined, json: boolean): Promise<ToolResult | undefined> {
    const risk = await this.scriptRisk(name, page);
    if (!risk || risk === "vault-code") return undefined;
    const why: Record<Exclude<ScriptRisk, "vault-code">, string> = {
      held: "while it ran, this page came to hold values browser_login filled from the vault (a filled document came back), so its result may show them. Submit the form or navigate away before running a script here.",
      unconfirmed:
        "while it ran, this page changed document, and the new one did not answer in time to confirm it holds no values browser_login filled from the vault. Try again once the page has loaded.",
      nearby:
        "while it ran, a tab of the same site (or a page it opened) came to hold values browser_login filled from the vault, which a script here could read. Submit that form or navigate that tab away before running a script here.",
      unreadable:
        "when it ended, another tab held values browser_login filled from the vault, and turno could not read the security origin of this page or of that tab, so it cannot rule out that the script reached them. Try again once the pages have loaded.",
    };
    return errorResult(`${name} ran, but its result is withheld: ${why[risk]}`, json);
  }

  /**
   * The script tools near the vault (`SCRIPT_TOOLS`) are refused on a page browser_login filled,
   * until it shows another document, and on a page of the same origin in another tab, which could
   * reach it; `browser_run_code_unsafe` runs code in this process, which can read the secret
   * store, so it is refused for an identity that has vault credentials at all. A script tool that
   * is not refused here runs on the page it was checked on (`script.pin`), is noted in
   * `agentCode`, whatever happens to the call next, and its call goes into `script`: the caller
   * ends it (`endScripts`) once the call is over. `signal` cancelling the call answers it.
   */
  private async refuseScript(
    name: string,
    backend: BrowserBackendInstance,
    script: ScriptScope,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    if (!SCRIPT_TOOLS.has(name)) return undefined;
    const ctx = backendContext(backend);
    // The page decided on, pinned before the check: what it decides holds for this page only.
    const page = ctx?.currentTab()?.page;
    const pin = page ? pinPage(page, name) : undefined;
    const risk = await this.scriptRisk(name, page);
    if (!risk) {
      // Not refused: the script may run, and browser_login no longer fills what it can reach.
      // Checked and noted with no await between, so a browser_login that starts either way sees
      // the script, or the script sees it (`AgentCode.fillStarts`).
      const filling = this.host.agentCode.fillRefusal(name);
      if (filling) {
        pin?.release();
        return filling;
      }
      // A call that passed the hold before a person step opened: the step checked for this state
      // with no await before it opened, so code that could reach every page does not start under it.
      if (name === "browser_run_code_unsafe" && this.stepHolds()) {
        pin?.release();
        return `${name} is refused while a person step (${HUMAN_STEP_TOOL}) is open: code run there can reach every page, where the person may type a password. Call it again once the step has ended.`;
      }
      const run = this.host.agentCode.scriptRuns(name, page, ctx);
      script.pin = pin;
      // Ended by the caller even if the call stops before the script runs.
      const call: ScriptCall = {
        answered: () => void run.then((c) => c.answered()).catch(() => {}),
        ended: async () => await (await run).ended(),
      };
      script.calls.push(call);
      answeredCalls.getStore()?.add(call);
      signal?.addEventListener("abort", () => call.answered(), { once: true });
      await run;
      return undefined;
    }
    pin?.release();
    if (risk === "vault-code") {
      const id = this.host.identity?.id;
      return `${name} is refused for browser identity "${id}" because it has vault credentials: it runs code in the server process, which can read the secret store. Use the other browser tools, or an identity without a vault.`;
    }
    const why: Record<Exclude<ScriptRisk, "vault-code">, string> = {
      unconfirmed:
        "is refused on this page for now: it held values browser_login filled from the vault, and its document did not answer in time to confirm it is another one. Try again once the page has loaded.",
      held: "is refused on this page: it holds values browser_login filled from the vault (or a password typed while recording or with the live view on). Submit the form or navigate away first.",
      nearby:
        "is refused on this page: another tab of the same site (or a page it opened) holds values browser_login filled from the vault, and a script here could read them through it. Submit that form or navigate that tab away first.",
      unreadable:
        "is refused on this page: another tab holds values browser_login filled from the vault, and turno could not read the security origin of this page or of that tab, so it cannot rule out that a script here reaches them. Try again once the pages have loaded, or submit that form or navigate that tab away first.",
    };
    return `${name} ${why[risk]}`;
  }

  /**
   * The script call of a call that is over: its page is read again, as it may show another
   * document by now (`AgentCode.scriptRuns`), and the page is no longer pinned. browser_login
   * waits until it is noted.
   */
  private endScripts(script: ScriptScope): void {
    // Not awaited: a page a dialog stopped answers late, and the result must not wait on it.
    for (const call of script.calls.splice(0)) void call.ended().catch(() => {});
    script.pin?.release();
    script.pin = undefined;
  }

  /** What stands against running a script tool now on `page`, if anything. */
  private async scriptRisk(name: string, page: Page | undefined): Promise<ScriptRisk | undefined> {
    if (!SCRIPT_TOOLS.has(name)) return undefined;
    const identity = this.host.identity;
    if (name === "browser_run_code_unsafe" && identity && vaultHasSites(identity.id, identity.env)) return "vault-code";
    // The check of a held page's last navigation (did it load another document?) is done first.
    await this.host.guard.settled();
    if (this.host.guard.unconfirmed(page)) return "unconfirmed";
    if (this.host.guard.holds(page)) return "held";
    const nearby = await this.host.guard.holdsNearby(page);
    if (nearby === "same") return "nearby";
    if (nearby === "unreadable") return "unreadable";
    return undefined;
  }

  /**
   * Whether a person step holds the browser now: from the moment it opens until `runStep` lets
   * the held calls resume (or the person resumes them), so a call that resumes with them is not
   * refused as if the step still ran. A step `runStep` does not run (a passkey prompt) holds
   * while it runs.
   */
  private stepHolds(): boolean {
    const running = this.steps.running;
    if (!running) return false;
    const hold = this.stepHold;
    if (!hold || hold.step !== running) return true;
    if (hold.released) return false;
    return hold.since === undefined || this.watch.gate.paused?.since === hold.since;
  }

  /**
   * Before a stock call runs: the browser context of its tab is watched (`agentCode`), and a
   * route it asks for counts from now, so a load while the call runs, or a call that fails
   * midway, is covered. A route is removed only after a `browser_unroute` that succeeded. Returns
   * why a route with a body of its own is refused where a value went in (`AgentCode.routeRefusal`).
   */
  private noteAgentCode(
    name: string,
    args: Record<string, unknown>,
    session: string,
    backend: BrowserBackendInstance,
  ): string | undefined {
    const page = backendContext(backend)?.currentTab()?.page;
    if (page) this.host.agentCode.watch(page.context());
    if (name !== "browser_route") return undefined;
    const baseURL = this.host.config.browser?.contextOptions?.baseURL;
    const now = this.host.guard.holdsAny() ? "filled" : this.stepHolds() ? "step" : undefined;
    const refused = this.host.agentCode.routeRefusal(args, now, typeof baseURL === "string" ? baseURL : undefined);
    if (refused) return refused;
    this.host.agentCode.routeAsked(session, args.pattern);
    if (ownBody(args)) this.host.agentCode.bodyRouteAsked(session, args.pattern);
    return undefined;
  }

  /** The files a stock call may have written (`withoutUnchosenUserTab`). */
  private writtenFiles(args: Record<string, unknown>): WrittenFiles {
    const cwd = this.info().cwd;
    const metaCwd = (args._meta as { cwd?: unknown } | undefined)?.cwd;
    const relativeTo = typeof metaCwd === "string" ? metaCwd : cwd;
    return {
      relativeTo,
      roots: outputRoots(this.host.config, cwd),
      ...(typeof args.filename === "string" ? { own: resolve(relativeTo, args.filename) } : {}),
    };
  }

  /**
   * The stock tools of this session, for a turno tool that runs them (`browser_batch`). In attach
   * mode `hidden` is true while the current tab is one of the person's that the agent has not
   * selected: the tool then sees no current page, as its stock calls there are refused.
   */
  /**
   * The stock tools a turno tool's steps call (a batch, an act or replay run, human help). With
   * `outerCall`, the steps wait for what that call waits for and nothing that began after it (the
   * closing of an ended session's tabs, which waits for the call itself).
   */
  private stockAccess(
    view: SessionView,
    signal?: AbortSignal,
    session?: string,
    hidden?: () => boolean,
    outerCall?: number,
    reports?: StepReports,
  ): StockAccess {
    const current = () => {
      if (hidden?.()) return undefined;
      // A pinned call (a script tool of a turno tool) acts on its page, or not at all.
      const pin = activePin();
      if (!pin) return backendContext(view.backend)?.currentTab()?.page;
      const why = pinRefusal(pin);
      if (why) throw new Error(why);
      return pin.page;
    };
    return {
      schemas: this.host.stockSchemas,
      formatError: (error) => upstream().utils.z.prettifyError(error),
      // A batch, a replay or an act run stops at its next step once the user pauses the agent.
      call: (name, args, options) =>
        this.watch.paused
          ? Promise.resolve(
              errorResult(
                `${PAUSED_STEP}: this step and the ones after it were not run. Your next call waits until they resume.`,
                !!(args._meta as { json?: boolean } | undefined)?.json,
              ),
            )
          : this.callStock(
              name,
              args,
              signal,
              { ...options, step: true, ...(outerCall === undefined ? {} : { outerCall }) },
              session,
            ).then((result) => {
              reports?.note(result);
              return result;
            }),
      held: () => (this.watch.paused ? PAUSED_STEP : undefined),
      page: async () => {
        const page = current();
        if (!page) return undefined;
        // A dialog in another page of the tab's family holds this page's scripts, the one that
        // reads its title too. Upstream reports a dialog of the tab itself in the step's result.
        const held = () => {
          const shown = this.dialogIn(page);
          return shown && shown !== page
            ? { url: page.url(), title: "", heldBy: { url: shown.url(), dialogs: this.openDialogs.get(shown) ?? [] } }
            : undefined;
        };
        const now = held();
        if (now) return now;
        // One that opens while the title is read ends the read.
        const wait = this.familyDialog(page, true);
        try {
          const title = await Promise.race([page.title().catch(() => ""), wait.shown.then(() => undefined)]);
          return title === undefined ? (held() ?? { url: page.url(), title: "" }) : { url: page.url(), title };
        } finally {
          wait.stop();
        }
      },
      currentPage: current,
      familyDialog: (own = false) => {
        const page = current();
        return page ? this.familyDialog(page, !own) : undefined;
      },
      shownDialog: () => {
        const page = current();
        const shown = page ? this.dialogIn(page) : undefined;
        return shown
          ? { url: shown.url(), own: shown === page, dialogs: this.openDialogs.get(shown) ?? [] }
          : undefined;
      },
    };
  }

  /**
   * Attach mode: a turno tool's result once a step of it left one of the person's tabs current
   * that the agent has not selected (its own tab closed). The tool's result may leave out what the
   * step said (a replay keeps only each step's outcome), so the note is added here when it is not
   * in the result already; either way it is marked said only now, as the agent gets it.
   */
  private withUserTabNote(
    result: ToolResult,
    unchosen: { page: Page; index: number } | undefined,
    json: boolean,
  ): ToolResult {
    if (!unchosen) {
      this.notedUserTab = undefined;
      return result;
    }
    if (this.notedUserTab === unchosen.page) return result;
    this.notedUserTab = unchosen.page;
    const said = result.content.some((c) => c.type === "text" && holdsUserTabNote((c as { text: string }).text, json));
    if (said) return result;
    const note = agentTabClosedNote(unchosen.index);
    return withNote(result, `### Note\n${note}`, json, "agentTabClosed", note);
  }

  /**
   * An action that stayed on the page answers with what changed since the page the session's
   * model holds (`snapshot-delta.ts`); every result keeps that page up to date.
   */
  private withChanges(
    session: string | undefined,
    name: string,
    args: Record<string, unknown>,
    result: ToolResult,
  ): ToolResult {
    const key = session ?? DIRECT_SESSION;
    const i = result.content.findIndex((part) => part.type === "text");
    if (i < 0) return result;
    const text = (result.content[i] as { text: string }).text;
    const changed = this.deltas.afterAction(key, name, text, (path) => {
      try {
        const yaml = readFileSync(isAbsolute(path) ? path : resolve(this.info().cwd, path), "utf8");
        return this.host.redactor.text(compactSnapshot(yaml));
      } catch {
        return undefined;
      }
    });
    // browser_read of the whole compact page is the page; a part, or its text, is not.
    const whole = name !== "browser_read" || (!args.target && args.full !== true && args.text !== true);
    this.deltas.saw(key, name, changed, whole);
    if (changed === text) return result;
    const content = [...result.content];
    content[i] = { ...content[i], text: changed } as ToolResult["content"][number];
    return { ...result, content };
  }

  /** mcpd said a client session ended: with `"sharing": "tabs"` its tabs are free at once. */
  async endSession(session: string): Promise<void> {
    // A flow the session was recording and never stopped is dropped with it.
    this.recorders.get(session)?.cancel();
    this.recorders.delete(session);
    this.clients.delete(session);
    this.deltas.forget(session);
    this.batchHints.forget(session);
    const current = this.current;
    if (!current) return;
    const running = await current.catch(() => undefined);
    await running?.sharing?.endSession(session);
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.runs.dispose();
    const current = this.current;
    this.current = undefined;
    this.live = undefined;
    this.launched = undefined;
    if (current) await current.then(({ backend }) => backend.dispose()).catch(() => {});
  }
}

/**
 * Attach mode: `browser_tabs` close on a tab the agent did not open (one of the user's) is
 * refused, so the agent never closes a page of the person's, by index or as its current tab.
 */
function refuseUserTabClose(
  name: string,
  args: Record<string, unknown>,
  backend: BrowserBackendInstance,
  governor: TabGovernor,
): string | undefined {
  if (name !== "browser_tabs" || args.action !== "close") return undefined;
  const context = backendContext(backend);
  const page = typeof args.index === "number" ? context?.tabs()[args.index]?.page : context?.currentTab()?.page;
  if (!page || governor.governs(page)) return undefined;
  const which = typeof args.index === "number" ? `Tab ${args.index}` : "The current tab";
  return `browser_tabs close is refused: ${which} (${page.url()}) is one of the person's own tabs, not one the agent opened, and in attach mode turno never closes those. Ask the person to close it if it should go.`;
}

/**
 * Attach mode: the agent works in one of the user's tabs only after choosing it with
 * `browser_tabs` select. When the agent's own current tab closes, upstream moves to a neighbouring
 * tab, which can be the user's; a call there is refused until the agent selects it or opens a tab.
 */
function refuseUnchosenUserTab(
  name: string,
  backend: BrowserBackendInstance,
  governor: TabGovernor,
  chosen: WeakSet<Page>,
): string | undefined {
  if (name === "browser_tabs" || name === "browser_close") return undefined;
  const unchosen = unchosenUserTab(backend, governor, chosen);
  if (!unchosen) return undefined;
  const { page, index } = unchosen;
  return `${name} is refused: the current tab (${index >= 0 ? `tab ${index}, ` : ""}${page.url()}) is one of the person's own tabs, which became current when the agent's tab closed. Open a tab of your own with browser_tabs new, or, if the person wants you to work in this one, select it with browser_tabs select first.`;
}

/**
 * Attach mode: the current tab when it is one of the person's that the agent has not selected
 * (it became current when the agent's own tab closed), with its index; else undefined.
 */
function unchosenUserTab(
  backend: BrowserBackendInstance,
  governor: TabGovernor,
  chosen: WeakSet<Page>,
): { page: Page; index: number } | undefined {
  const context = backendContext(backend);
  const page = context?.currentTab()?.page;
  if (!page || page.isClosed() || governor.governs(page) || chosen.has(page)) return undefined;
  return { page, index: context?.tabs().findIndex((t) => t.page === page) ?? -1 };
}

/** The sections of a stock result that describe the current tab, by title and by JSON key. */
const CURRENT_TAB_SECTIONS = ["Page", "Modal state", "WebMCP tools", "Snapshot", "Events", "Paused"];
const CURRENT_TAB_KEYS = [
  "page",
  "modal state",
  "modalState",
  "webmcpTools",
  "webmcp tools",
  "snapshot",
  "events",
  "paused",
];

/** How `agentTabClosedNote` starts, and the Note section that holds it. */
const AGENT_TAB_CLOSED = "The agent's tab closed, and the tab now current";
const USER_TAB_NOTE = new RegExp(`(^|\\n)### Note\\n${AGENT_TAB_CLOSED}`);

/**
 * Whether a result's text holds the note of `agentTabClosedNote`: a `### Note` section that starts
 * with it, or in JSON `turno.agentTabClosed`. Page text that merely quotes it does not count.
 */
function holdsUserTabNote(text: string, json: boolean): boolean {
  if (json) {
    try {
      const turno = (JSON.parse(text) as { turno?: { agentTabClosed?: unknown } }).turno;
      if (typeof turno?.agentTabClosed === "string") return true;
    } catch {
      /* not JSON: a text result */
    }
  }
  return USER_TAB_NOTE.test(text);
}

/** What a result says instead of the person's tab that became current when the agent's tab closed. */
function agentTabClosedNote(index: number): string {
  return `${AGENT_TAB_CLOSED}${index >= 0 ? ` (tab ${index})` : ""} is one of the person's own tabs, which the agent has not selected: this result shows nothing of it. Open a tab of your own with browser_tabs new, or, if the person wants you to work in that tab, select it with browser_tabs select.`;
}

/** Where a call's files come from and may go: what `withoutUnchosenUserTab` may remove. */
interface WrittenFiles {
  /** The folder upstream's links are relative to: the call's `_meta.cwd`, else the client's. */
  relativeTo: string;
  /** Upstream's output folders for this call (`outputDir` in upstream's context). */
  roots: readonly string[];
  /** The file the agent named with `filename`, resolved, when it did. */
  own?: string;
}

/** Upstream's output folder for a client folder: the config's, else `.playwright-mcp` there or in the temp folder. */
function outputRoots(config: McpConfig, cwd: string): string[] {
  if (config.outputDir) return [resolve(config.outputDir)];
  const base = config.skillMode ? ".playwright-cli" : ".playwright-mcp";
  return [join(cwd, base), join(tmpdir(), base)];
}

/** The real path of a file, or undefined when it does not exist. */
function realPath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

/**
 * Removes a file upstream wrote of the person's tab, from a link in the result. Only a file inside
 * upstream's output folder, or the one the agent named itself: page text in a result can look like
 * a link, and must never remove anything else.
 */
function removeWritten(link: string, files: WrittenFiles): void {
  const real = realPath(isAbsolute(link) ? link : resolve(files.relativeTo, link));
  if (!real) return;
  const inside = files.roots.some((root) => {
    const base = realPath(root);
    if (!base) return false;
    const rel = relative(base, real);
    return rel !== "" && !isAbsolute(rel) && rel.split(sep)[0] !== "..";
  });
  const own = files.own !== undefined && realPath(files.own) === real;
  if (!inside && !own) return;
  try {
    rmSync(real, { force: true });
  } catch {
    /* best effort: the result leaves it out either way */
  }
}

/**
 * Attach mode: when the tab now current is one of the person's that the agent never selected (its
 * own tab closed and upstream moved there), the result leaves out what upstream read of that tab
 * (its page line, snapshot, dialog and events), and the snapshot file upstream wrote of it is
 * removed. With `index`, a note says why (once per tab: `callStock`). The tab list stays, as
 * `browser_tabs` list shows it.
 */
export function withoutUnchosenUserTab(
  result: ToolResult,
  index: number | undefined,
  json: boolean,
  files: WrittenFiles,
): ToolResult {
  const note = index === undefined ? undefined : agentTabClosedNote(index);
  const noted = (r: ToolResult) => (note ? withNote(r, `### Note\n${note}`, json, "agentTabClosed", note) : r);
  const first = result.content[0];
  // Images are the agent's own tab's: a screenshot is taken before the result is put together.
  if (!first || first.type !== "text") return noted(result);
  const text = (first as { text: string }).text;
  let kept: string;
  if (json) {
    try {
      const payload = JSON.parse(text) as Record<string, unknown>;
      const snapshot = payload.snapshot as { file?: unknown } | undefined;
      if (typeof snapshot?.file === "string") removeWritten(snapshot.file, files);
      for (const key of CURRENT_TAB_KEYS) delete payload[key];
      kept = JSON.stringify(payload, null, 2);
    } catch {
      kept = text;
    }
  } else {
    kept = text
      .split(/^(?=### )/m)
      .filter((part) => {
        const [head, line] = part.split("\n", 2);
        const title = head?.slice(4).trim();
        if (!title || !CURRENT_TAB_SECTIONS.includes(title)) return true;
        // Upstream's link is the section's first line, as its own parser reads it.
        const link = title === "Snapshot" ? /^- \[Snapshot\]\(([^)]+)\)$/.exec(line ?? "")?.[1] : undefined;
        if (link) removeWritten(link, files);
        return false;
      })
      .join("")
      .trimEnd();
  }
  return noted({ ...result, content: [{ ...first, text: kept }, ...result.content.slice(1)] });
}

/**
 * Attach mode: the downloads the call started, which Chrome saved where it saves the person's
 * (`attach-tabs.ts`). A navigation to a download fails upstream ("Download is starting"), as
 * Playwright hears of no download then; it did start one, which the result says instead.
 */
function withDownloads(
  result: ToolResult,
  downloads: readonly Download[],
  name: string,
  args: Record<string, unknown>,
  json: boolean,
): ToolResult {
  const first = result.content[0];
  const text = first?.type === "text" ? (first as { text: string }).text : "";
  const started = result.isError === true && name === "browser_navigate" && /Download is starting/.test(text);
  if (!started && !downloads.length) return result;
  const note = downloadsNote(downloads.length ? downloads : [{ url: String(args.url), name: "" }]);
  if (!started) return withTrailer(result, "Downloads", note, "downloads", json);
  return {
    content: [
      {
        type: "text",
        text: json ? JSON.stringify({ turno: { downloads: note } }, null, 2) : `### Downloads\n${note}`,
      },
    ],
  };
}

/**
 * A script's result when the page's web storage could not be read after it: what the script
 * returned is shown only once the read has run, so it waits for the next call. The result's modal
 * state (the dialog the page shows) stays, for the agent to answer it.
 */
function unreadScriptResult(name: string, result: ToolResult, json: boolean): ToolResult {
  const modal = result.content
    .map((part) =>
      part.type === "text"
        ? /^### Modal state\n[\s\S]*?(?=^### |$(?![\s\S]))/m.exec((part as { text: string }).text)?.[0]
        : undefined,
    )
    .find((section) => section !== undefined)
    ?.trimEnd();
  return errorResult(
    `${name} ran, but its result is not shown: this page's web storage could not be read after it, and a script's result is shown only once it has been. What the script did in the page stays done. If the page shows a dialog, answer it with browser_handle_dialog first, then run the script again.${modal ? `\n\n${modal}` : ""}`,
    json,
  );
}

/** Attach mode: a `browser_tabs` select that made one of the user's tabs current says so. */
function userTabSelected(
  name: string,
  args: Record<string, unknown>,
  backend: BrowserBackendInstance,
  governor: TabGovernor,
  result: ToolResult,
  json: boolean,
  chosen: WeakSet<Page>,
): ToolResult {
  if (name !== "browser_tabs" || args.action !== "select" || result.isError) return result;
  const page = backendContext(backend)?.currentTab()?.page;
  if (!page || governor.governs(page)) return result;
  chosen.add(page);
  return withNote(
    result,
    `### The person's tab\nTab ${args.index} is one of the person's own tabs, not one the agent opened: navigating or acting here changes their page, and turno will not close it.`,
    json,
    "personTab",
    { index: args.index, url: page.url() },
  );
}

/**
 * A page that closes its own tab during or right after an action (an authorization popup that
 * calls `window.close()` once the person allows access) can close it while the action still waits
 * on the page (`locator.click: Target page, context or browser has been closed`, as on Linux) or
 * while upstream reads the snapshot for the result (`ariaSnapshot: ...`), and the action, which
 * ran, would come back as an error. True when that is what happened: the error says so and the
 * page did close (waited for up to 2 s, as upstream moves to a neighbouring tab when it hears of it).
 */
async function closedOwnTab(page: Page | undefined, name: string, result: ToolResult): Promise<boolean> {
  if (!page || !result.isError || name === "browser_snapshot") return false;
  const first = result.content[0];
  const text = first?.type === "text" ? (first as { text: string }).text : "";
  if (!/\w+(\.\w+)?: Target page, context or browser has been closed/.test(text)) return false;
  if (!page.isClosed()) await page.waitForEvent("close", { timeout: 2_000 }).catch(() => {});
  return page.isClosed();
}

/**
 * The result of an action whose page closed its own tab (`closedOwnTab`): the snapshot of the tab
 * now current, after a note. With `hidden` (attach mode: that tab is one of the person's the agent
 * has not selected), no snapshot of it is taken; `withoutUnchosenUserTab` says why.
 */
async function afterOwnClose(
  backend: BrowserBackendInstance,
  args: Record<string, unknown>,
  hidden: boolean,
): Promise<ToolResult> {
  const json = !!(args._meta as { json?: boolean } | undefined)?.json;
  if (hidden) {
    const done = "The page closed its own tab after the action.";
    return {
      content: [{ type: "text", text: json ? JSON.stringify({ result: done }, null, 2) : `### Result\n${done}` }],
    };
  }
  const snapshot = await backend.callTool("browser_snapshot", args._meta ? { _meta: args._meta } : {});
  const head = snapshot.content[0];
  if (snapshot.isError || head?.type !== "text" || json) return snapshot;
  const note = "### Note\nThe page closed its own tab after the action; this is the tab now current.\n";
  return {
    ...snapshot,
    content: [{ ...head, text: note + (head as { text: string }).text }, ...snapshot.content.slice(1)],
  };
}

/**
 * The config of one launch: a copy, so a change for this session (a batch's snapshot-free
 * steps) does not reach another, with the identity's `settle` unless the user set
 * Playwright's own `--timeout-settle`, `PLAYWRIGHT_MCP_TIMEOUT_SETTLE` or `timeouts.settle` in a
 * config file, which win.
 */
export function configForSession(config: McpConfig, cliOptions: Record<string, unknown>, tuning: Tuning): McpConfig {
  const timeouts = { ...config.timeouts };
  if (tuning.settleMs !== undefined && !userSetSettle(config, cliOptions)) timeouts.settle = tuning.settleMs;
  return { ...config, timeouts, snapshot: { ...config.snapshot } };
}

function userSetSettle(config: McpConfig, cliOptions: Record<string, unknown>): boolean {
  if (cliOptions.timeoutSettle !== undefined) return true;
  if (!config.configFile) return false;
  try {
    const file = JSON.parse(readFileSync(resolve(config.configFile), "utf8")) as { timeouts?: { settle?: unknown } };
    return file.timeouts?.settle !== undefined;
  } catch {
    return false;
  }
}

/** After NEEDS_AUTH, fail at once for a short while instead of opening Chrome on every call. */
function refuseWhileNeedsAuth(identity: IdentityRef): void {
  const health = readIdentitySettings(identity.id, identity.env)?.health;
  const last = readHealth(identity.id, identity.env);
  if (
    health &&
    last?.status === "needs_auth" &&
    last.url === health.url &&
    Date.now() - Date.parse(last.checkedAt) < NEEDS_AUTH_HOLD_MS
  ) {
    throw new Error(needsAuthMessage(identity.id, last));
  }
}

/**
 * Once an identity's Chrome runs: watch its pages for challenges (the reputation
 * log) and, when identity.json has a health check that is due, run it; a page without the
 * proof of a signed-in session throws NEEDS_AUTH, and the call fails with that message.
 */
async function afterIdentityLaunch(
  identity: IdentityRef,
  launched: LaunchedBrowser,
  onChallenge?: (event: Omit<ChallengeEvent, "ts">) => void,
  onCheck?: (page: Page, found: Promise<PageChallenge | undefined>) => void,
): Promise<void> {
  const { id, env } = identity;
  watchChallenges(
    launched.context,
    (event) => {
      onChallenge?.(event);
      try {
        recordChallenge(id, env, event);
      } catch {
        /* the log is best effort; a full disk must not break a tool call */
      }
    },
    onCheck ? { onCheck: (page, found) => onCheck(page as unknown as Page, found) } : {},
  );
  const own = readIdentitySettings(id, env)?.health;
  // The check `login` found is a guess: it is run and reported, but it never refuses the launch.
  const detected = own === undefined ? readDetectedHealth(id, env) : undefined;
  const check = own || detected;
  if (!check || !healthDue(readHealth(id, env), check)) return;
  const record = await runHealthCheck(launched.context as unknown as HealthContext, check);
  writeHealth(id, env, record);
  if (record.status === "needs_auth") {
    process.stderr.write(
      `turno-browser-mcp: ${id} needs a new sign-in (${record.detail} at ${new UrlMask().text(record.url)})\n`,
    );
    if (!detected) throw new Error(needsAuthMessage(id, record));
  }
}

/**
 * identity.json as the server starts: its opt-in keys and its policy. The tool list is fixed for
 * the life of the server (natural language actions per connection), so turning a feature on or
 * changing the policy takes a restart; turning a feature off is honored at the next call, since
 * each opt-in tool reads identity.json again. An invalid file lists nothing extra (the first
 * launch reports the problem).
 */
function startSettings(identity: IdentityRef | undefined): IdentitySettings | undefined {
  if (!identity) return undefined;
  try {
    return readIdentitySettings(identity.id, identity.env);
  } catch {
    return undefined;
  }
}

/**
 * A capability (`--caps`, the config's `capabilities`) whose every tool the policy turns off
 * would add nothing but a way around it: the server refuses to start with one.
 */
function refuseCaps(
  config: McpConfig,
  policy: IdentityPolicy | undefined,
  disabled: ReadonlyMap<string, string>,
  identity: IdentityRef | undefined,
): void {
  if (!policy || !identity) return;
  const all = upstream().tools.browserTools;
  for (const cap of config.capabilities ?? []) {
    const of = all.filter((t) => t.capability === cap);
    if (of.length && of.every((t) => disabled.has(t.schema.name)))
      throw new Error(
        `--caps ${cap} does not go with the policy of browser identity "${identity.id}": it turns off ${of.map((t) => t.schema.name).join(", ")}. Start the server without that capability.`,
      );
  }
}

/** The system locale, read once per process (on macOS it runs `defaults`). */
let systemLocaleRead: { value: string | undefined } | undefined;
let systemProxyRead: { value: SystemProxy | undefined } | undefined;

/** The system's proxy, read once per process: Chrome itself reads it again as it changes. */
function cachedSystemProxy(): SystemProxy | undefined {
  systemProxyRead ??= { value: systemProxy() };
  return systemProxyRead.value;
}

function cachedSystemLocale(): string | undefined {
  systemLocaleRead ??= { value: systemLocale() };
  return systemLocaleRead.value;
}

/** `{ [key]: value }`, or nothing when the value is undefined. */
function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
}

/**
 * The capabilities the server lists: the server's own `--caps` (or its config's) when given,
 * else the defaults (`defaults.ts`): vision, pdf, devtools (not in attach mode, nor with
 * record.traces, which uses the same tracer), network (not in attach mode or when the policy
 * turns it off) and storage (not in attach mode or when the policy turns it off). `off` says why
 * each default capability left out is off.
 */
function defaultCaps(
  config: McpConfig,
  settings: IdentitySettings | undefined,
  options: HostOptions,
): { config: McpConfig; off: Map<string, string> } {
  if (config.capabilities) {
    const given = config.capabilities;
    const off = DEFAULT_CAPS.filter((cap) => !given.includes(cap)).map(
      (cap) => [cap, "the server's --caps leaves it out"] as const,
    );
    return { config, off: new Map(off) };
  }
  const engine = startEngine(settings, options);
  const policy = options.identity ? settings?.policy : undefined;
  const effective = resolveDefaults(settings, {
    identity: options.identity !== undefined,
    engine,
    ...(policy ? { policy } : {}),
  });
  const off = new Map<string, string>();
  for (const cap of DEFAULT_CAPS) {
    const { value, origin } = effective.caps[cap];
    if (value !== true) off.set(cap, origin.from === "auto" ? origin.because : "it is off");
  }
  return { config: { ...config, capabilities: DEFAULT_CAPS.filter((cap) => !off.has(cap)) }, off };
}

/** The engine the flags and identity.json pick as the server starts (`chrome` when they do not resolve). */
function startEngine(settings: IdentitySettings | undefined, options: HostOptions): string {
  try {
    const kind = engineChoice(options.engineFlags ?? options.engine?.flags ?? {}, settings).kind;
    return kind === "default" ? "chrome" : kind;
  } catch {
    return "chrome"; // the first launch reports a bad engine setting
  }
}

/** Builds the host for a resolved config: tool list, engine and session factory. */
export function createHost(options: HostOptions): Host {
  const { tools } = upstream();
  const { cliOptions } = options;
  const atStart = startSettings(options.identity);
  const given = options.config.capabilities;
  const { config, off } = defaultCaps(options.config, atStart, options);
  const policy = options.identity ? atStart?.policy : undefined;
  // The tools a policy turns off are not listed, and the session's browser does not know them.
  const disabled = disabledTools(policy);
  // A call to a tool of a capability left out is refused before the browser starts, with why.
  const offTools = new Map(
    tools.browserTools
      .filter((t) => off.has(t.capability) && !disabled.has(t.schema.name))
      .map(
        (t) =>
          [
            t.schema.name,
            `${t.schema.name} is not available: the ${t.capability} capability is off (${off.get(t.capability)}).`,
          ] as const,
      ),
  );
  // Only a capability the server was given is refused: a default one the policy turns off is left out.
  refuseCaps(options.config, policy, disabled, options.identity);
  const clash = capsEngineClash(startEngine(atStart, options), given);
  if (clash) throw new Error(clash);
  const stock = tools.filteredTools(config).filter((t) => !disabled.has(t.schema.name));
  const stockSchemas = new Map(stock.map((t) => [t.schema.name, t.schema.inputSchema]));
  const stockTypes = new Map(stock.map((t) => [t.schema.name, t.schema.type]));
  // The model for natural language actions and the captcha solver, from identity.json and the
  // server's environment; the client's sampling is added per connection in `listTools`.
  const identityEnv = options.identity?.env;
  const actFallback = identityEnv ? (options.providers?.actFallback ?? resolveActFallback(identityEnv)) : undefined;
  const actKey = atStart?.act as ActKey;
  const actOn = (sampling: boolean) => !!actFallback && actListed(actKey, actFallback, sampling);
  const captcha = identityEnv ? resolveCaptchaSource(atStart?.captcha, identityEnv) : undefined;
  // Scripts in the page's own context: only when the environment asks for them (a bad value fails here).
  const pageScripts = pageScriptsOn(identityEnv ?? process.env);
  const turnoTools = [
    ...(options.turnoTools ?? TURNO_TOOLS),
    ...optInTools({ act: actOn(true), captcha: !!captcha && captcha.kind !== "none", pageScripts }),
  ].filter((t) => !disabled.has(t.schema.name));
  checkTurnoTools(turnoTools, tools.browserTools);
  const turno = new Map(turnoTools.map((t) => [t.schema.name, t]));
  const engine = options.engine ?? createEngine(config, options.engineFlags);
  const engineFlags = options.engineFlags ?? engine.flags ?? {};
  const schemas = [...stock.map((t) => t.schema), ...turnoTools.map((t) => t.schema)];
  // A client without sampling sees them only when the environment or identity.json has a model.
  const withoutSampling = actOn(false) ? schemas : schemas.filter((t) => !ACT_TOOL_NAMES.includes(t.name));
  const sessionsByName = new Map<string, number>();
  const title = (clientInfo: ClientInfo) => {
    const count = (sessionsByName.get(clientInfo.clientName) ?? 0) + 1;
    sessionsByName.set(clientInfo.clientName, count);
    return count > 1 ? `${clientInfo.clientName} (${count})` : clientInfo.clientName;
  };
  const redactor = new Redactor();
  // Read as the server starts, so the first call seldom waits for the secret store.
  const vaultRedaction = options.identity
    ? new VaultRedaction(options.identity, redactor, options.vaultStore)
    : undefined;
  void vaultRedaction?.refresh();
  // What the server says on stderr (server.log for a background server) leaves through it too.
  if (options.identity) redactStream(process.stderr, redactor);
  const guard = new VaultGuard();
  const agentCode = new AgentCode();
  // A page the guard holds is one a value went into: a route with a body of its own stays off its site.
  guard.onMark = (page) => agentCode.filled(page);
  // A one-time code helper the variable names wrongly is said once as the server starts.
  const helperProblem = options.identity ? codeHelperState(options.identity.env).problem : undefined;
  if (helperProblem) process.stderr.write(`turno-browser-mcp: ${helperProblemNote(helperProblem)}\n`);
  const live = options.identity ? liveServerFor(options, options.identity, redactor, guard) : undefined;
  const shared = {
    config,
    cliOptions,
    stock,
    stockSchemas,
    stockTypes,
    offTools,
    turno,
    engine,
    tuning: options.tuning ?? {},
    redactor,
    guard,
    agentCode,
    storage: new StorageGuard(redactor),
    ...(vaultRedaction ? { vaultRedaction } : {}),
    tabLocks: options.tabLocks ?? {},
    engineFlags,
    pressure: options.memory ?? memoryPressureProbe(),
    snapshotForm: options.snapshot ?? snapshotForm(),
    ...(given ? { caps: given } : {}),
    ...(live ? { live } : {}),
    ...(options.identity ? { identity: options.identity } : {}),
    ...(options.vaultStore ? { vaultStore: options.vaultStore } : {}),
    ...(options.providers ? { providers: options.providers } : {}),
    ...(policy ? { policy } : {}),
    ...(actFallback ? { actFallback } : {}),
    ...(captcha && captcha.kind !== "none" && turno.has("browser_solve_captcha")
      ? { solver: captchaSourceLabel(captcha) }
      : {}),
  };
  return {
    config,
    ...(live ? { live } : {}),
    redact: (text) => redactor.text(text),
    listTools: (client) => (client?.sampling === false ? withoutSampling : schemas).map(toMcpTool),
    factory: {
      name: SERVER_INFO.name,
      nameInConfig: "playwright",
      version: SERVER_INFO.version,
      toolSchemas: schemas,
      create: async () => new SessionBackend(shared, title),
    },
  };
}

/**
 * The live view server of an identity, when `--live` or identity.json `live.enabled` turns it
 * on; it starts listening at once, so a pause works before the browser starts.
 */
function liveServerFor(
  options: HostOptions,
  identity: IdentityRef,
  redactor: Redactor,
  guard: VaultGuard,
): LiveServer | undefined {
  const settings = (): IdentitySettings | undefined => {
    try {
      return readIdentitySettings(identity.id, identity.env);
    } catch {
      return undefined; // the first launch reports a bad identity.json
    }
  };
  const policy = resolveLive(settings()?.live, options.live);
  if (!policy.enabled) return undefined;
  const log = (line: string) => process.stderr.write(`turno-browser-mcp: ${line}\n`);
  const server = new LiveServer({
    identity,
    policy,
    guard,
    redactor,
    ...(options.vaultStore ? { vaultStore: options.vaultStore } : {}),
    headless: options.config.browser.launchOptions?.headless === true,
    // Before a launch, the engine identity.json and the flags would pick.
    viewRefusal: (engine) => {
      if (engine) return viewRefusal(engine);
      try {
        return viewRefusal(engineChoice(options.engineFlags ?? options.engine?.flags ?? {}, settings()).kind);
      } catch {
        return undefined;
      }
    },
    log,
    uiLocale: () => uiLocale(settings()),
    openWindow: (url) => openLiveWindow(url, identity.env),
  });
  server.start().catch((error) => log(`the live view did not start: ${(error as Error).message}`));
  return server;
}

/**
 * The live view in an app window of the person's own Chromium browser (`cli/app-window.ts`), as
 * `turno-browser live` opens it; for the side panel's button. False when none was found.
 */
async function openLiveWindow(url: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  const app = appWindowCommand(url);
  if (!app) return false;
  return await new Promise<boolean>((resolve) => {
    const child = spawn(app.command, app.args, { stdio: "ignore", env, detached: true, windowsHide: true });
    child.on("error", () => resolve(false));
    child.on("spawn", () => {
      child.unref();
      resolve(true);
    });
  });
}

/** The workspace roots the client offers, as upstream reads them (first root, or cwd). */
async function clientInfoOf(server: Server): Promise<ClientInfo> {
  let cwd = process.cwd();
  if (server.getClientCapabilities()?.roots) {
    const { roots } = await server.listRoots().catch(() => ({ roots: [] as { uri: string }[] }));
    for (const root of roots) {
      try {
        cwd = fileURLToPath(new URL(root.uri));
        break;
      } catch {
        /* not a file URL: try the next root */
      }
    }
  }
  return { cwd, clientName: server.getClientVersion()?.name ?? "Playwright MCP" };
}

/**
 * MCP sampling for a tool call, when the client declared it. `relatedRequestId` in `_meta` is
 * how mcpd routes a server's request back to the session whose call is in flight (several
 * sessions share one server with `"sharing": "tabs"`).
 */
function samplerFor(server: Server, requestId: string | number): Sampler | undefined {
  if (!server.getClientCapabilities()?.sampling) return undefined;
  return async (request, signal) => {
    const result = await server.createMessage(
      {
        ...request,
        includeContext: "none",
        temperature: 0,
        _meta: { relatedRequestId: requestId },
      },
      { ...(signal ? { signal } : {}), timeout: 600_000 },
    );
    const content = result.content as { type: string; text?: string } | { type: string; text?: string }[];
    const parts = Array.isArray(content) ? content : [content];
    return {
      text: parts
        .filter((p) => p.type === "text")
        .map((p) => p.text ?? "")
        .join("\n"),
      model: result.model,
    };
  };
}

/** Progress notifications for a call whose client gave a progress token. */
function progressFor(
  token: string | number | undefined,
  send: (notification: { method: "notifications/progress"; params: Record<string, unknown> }) => Promise<void>,
): Progress | undefined {
  if (token === undefined) return undefined;
  return (elapsedMs, message) => {
    void send({
      method: "notifications/progress",
      params: { progressToken: token, progress: Math.round(elapsedMs / 1000), message },
    }).catch(() => {});
  };
}

/** The one session backend that every connection of a shared host uses (`shareHost`). */
interface SharedBackend {
  /** The backend, created on the first use, with the first connection's client info. */
  get(server: Server): Promise<SessionBackend>;
  /** The backend when it exists, without creating it. */
  peek(): Promise<SessionBackend> | undefined;
  /** The servers connected now, told when the page's tools change. */
  servers: Set<Server>;
}

/**
 * An MCP server for one connection of this host, on any transport: with its own session
 * backend (stdio, one browser per connection), or on the backend of a shared host.
 */
function createServer(host: Host, shared?: SharedBackend): Server {
  // The experimental capability asks mcpd to say when a client session ends (`session.ts`).
  const server = new Server(SERVER_INFO, {
    capabilities: { tools: { listChanged: true }, experimental: { [SESSION_CAPABILITY]: {} } },
  });
  let own: Promise<SessionBackend> | undefined;
  const session = (): Promise<SessionBackend> => {
    if (shared) return shared.get(server);
    own ??= (async () => {
      const clientInfo = await clientInfoOf(server);
      const b = (await host.factory.create(clientInfo)) as SessionBackend;
      await b.initialize(clientInfo);
      b.on("dynamictoolschange", () => void server.sendToolListChanged().catch(() => {}));
      return b;
    })();
    own.catch(() => {
      own = undefined;
    });
    return own;
  };
  const existing = () => (shared ? shared.peek() : own);
  shared?.servers.add(server);
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const live = await existing()?.catch(() => undefined);
    const sampling = Boolean(server.getClientCapabilities()?.sampling);
    return {
      tools: [...host.listTools({ sampling }), ...(live?.dynamicTools() ?? [])] as ToolSchemaJson[] as never,
    };
  });
  server.setRequestHandler(CallToolRequestSchema, async (request, extra): Promise<CallToolResult> => {
    try {
      const b = await session();
      const args = (request.params.arguments ?? {}) as Record<string, unknown>;
      const meta = request.params._meta;
      const sessionId = sessionFromMeta(meta);
      // The agent behind the call: mcpd says it; on a shared host each connection is one agent.
      const client = clientFromMeta(meta) ?? (shared && sessionId ? server.getClientVersion()?.name : undefined);
      const result = await b.callTool(
        request.params.name,
        args,
        extra.signal,
        sessionId,
        samplerFor(server, extra.requestId),
        client,
        progressFor(meta?.progressToken, extra.sendNotification),
      );
      return mergeTextParts(result) as CallToolResult;
    } catch (error) {
      let text: string;
      try {
        text = host.redact(String(error));
      } catch {
        // Never the raw error: it may hold a value the redactor was hiding.
        text = "The tool failed, and its error could not be redacted, so it is not shown.";
      }
      return { content: [{ type: "text", text: `### Error\n${text}` }], isError: true };
    }
  });
  server.fallbackNotificationHandler = async (notification) => {
    // On a shared host the sessions are the connections, which the host ends itself.
    if (shared || notification.method !== SESSION_ENDED_METHOD) return;
    const session = sessionFromMeta({ [SESSION_META_KEY]: notification.params?.session });
    if (session !== undefined) await (await own?.catch(() => undefined))?.endSession(session);
  };
  const previous = server.onclose;
  server.onclose = () => {
    previous?.();
    if (shared) shared.servers.delete(server);
    else void own?.then((b) => b.dispose()).catch(() => {});
  };
  return server;
}

/**
 * One browser for many connections: the background server's host. Each connection gets its own
 * MCP server, and every one of them calls the same session backend, so the connections share the
 * identity's one Chrome the way mcpd's client sessions share one stdio server. The caller puts
 * each connection's client session in the `_meta` of its calls (`SESSION_META_KEY`), which keys
 * the tabs of `"sharing": "tabs"`, and ends it with `endSession`.
 */
export interface SharedHost {
  /** Serves one connection on `transport`. Closing it leaves the browser open. */
  connect(transport: Transport): Promise<Server>;
  /** A client session ended: with `"sharing": "tabs"` its tabs are free at once. */
  endSession(session: string): Promise<void>;
  /** The open browser's tabs (`SessionBackend.tabRows`); empty while none is open. Starts nothing. */
  tabs(): Promise<TabRow[]>;
  /** Closes the browser. */
  dispose(): Promise<void>;
}

export function shareHost(host: Host): SharedHost {
  let backend: Promise<SessionBackend> | undefined;
  const servers = new Set<Server>();
  const shared: SharedBackend = {
    servers,
    peek: () => backend,
    get(server) {
      backend ??= (async () => {
        const clientInfo = await clientInfoOf(server);
        const b = (await host.factory.create(clientInfo)) as SessionBackend;
        await b.initialize(clientInfo);
        b.on("dynamictoolschange", () => {
          for (const s of servers) void s.sendToolListChanged().catch(() => {});
        });
        return b;
      })();
      backend.catch(() => {
        backend = undefined;
      });
      return backend;
    },
  };
  return {
    async connect(transport) {
      const server = createServer(host, shared);
      await server.connect(transport);
      return server;
    },
    async endSession(session) {
      await (await backend?.catch(() => undefined))?.endSession(session);
    },
    async tabs() {
      return (await (await backend?.catch(() => undefined))?.tabRows()) ?? [];
    },
    async dispose() {
      const b = await backend?.catch(() => undefined);
      backend = undefined;
      await b?.dispose();
    },
  };
}

/** Serves the host: stdio by turno, `--port` by upstream's HTTP server. */
export async function serve(host: Host, transport?: Transport): Promise<Server | undefined> {
  if (host.config.server.port !== undefined && !transport) {
    await upstream().tools.start(host.factory, host.config.server);
    return undefined;
  }
  const server = createServer(host);
  await server.connect(transport ?? new StdioServerTransport());
  return server;
}

/**
 * Parses the Playwright MCP flags with upstream's definitions and serves them with turno's
 * host. Mirrors the action of upstream's program: exit watchdog, `--vision`, `tracing`, config.
 */
export async function runHost(
  args: string[],
  options: {
    identity?: IdentityRef;
    tuning?: TuningFlags;
    engineFlags?: EngineFlags;
    live?: LiveFlags;
    /**
     * Serves the host instead of stdio or `--port` (`--background`). Such a server has no client
     * on stdin, so upstream's watchdog, which exits when stdin closes, is not installed.
     */
    serve?: (host: Host) => Promise<void>;
  } = {},
): Promise<void> {
  const { utils, core, version } = upstream();
  const { identity, tuning, engineFlags, live } = options;
  const serveWith = options.serve;
  const Command = utils.program.constructor;
  const program = new Command().version(`Version ${version}`).name("Playwright MCP");
  upstream().tools.decorateMCPCommand(program);
  program.action(async (options) => {
    if (!serveWith) upstream().tools.setupExitWatchdog();
    if (options.vision) {
      console.error("The --vision option is deprecated, use --caps=vision instead");
      options.caps ??= [];
      (options.caps as string[]).push("vision");
    }
    if ((options.caps as string[] | undefined)?.includes("tracing")) (options.caps as string[]).push("devtools");
    const config = await upstream().tools.resolveCLIConfigForMCP(options);
    const host = createHost({
      config,
      cliOptions: options,
      ...(identity ? { identity } : {}),
      ...(tuning ? { tuning } : {}),
      ...(engineFlags ? { engineFlags } : {}),
      ...(live ? { live } : {}),
    });
    if (serveWith) await serveWith(host);
    else await serve(host);
  });
  try {
    await program.parseAsync(args, { from: "user" });
  } catch (error) {
    console.error((error as Error).message);
    core.utils.gracefullyProcessExitDoNotHang(1);
  }
}

/** Why the person cannot answer Chrome's passkey window: a headless Chrome has none to show. */
function passkeyUnseenReason(id: string | undefined): string {
  const b = names().browser;
  const login = id
    ? `, or to sign in to this site once in a window with \`${b} login ${id}\` after this session ends`
    : "";
  return `this Chrome runs without a window (--headless) and the live view shows only the page, never Chrome's own windows, so the person cannot see that window. Ask the person to start turno-browser-mcp without --headless${login}.`;
}

/** A result with the passkey notes a call takes, first (under `turno.passkey` in JSON). */
function withPasskeyNotes(result: ToolResult, notes: readonly PasskeyNote[], json: boolean): ToolResult {
  if (!notes.length) return result;
  const text = notes.map((n) => `### Passkey\n${n.text}`).join("\n\n");
  const all = notes.map((n) => ({ ...n.data, note: n.text }));
  const data = all.length === 1 ? all[0] : all;
  return withNote(result, text, json, "passkey", json ? data : text);
}

/** How a step ended, for a call that asked as text or as JSON. */
type StepResultOf = (json: boolean) => ToolResult;

/** The step table of a watch: every session of one browser shares its pause, and its step. */
const STEP_TABLES = new WeakMap<BrowserWatch, StepTable<StepResultOf>>();
function stepTableOf(watch: BrowserWatch): StepTable<StepResultOf> {
  const table = STEP_TABLES.get(watch) ?? new StepTable<StepResultOf>();
  STEP_TABLES.set(watch, table);
  return table;
}

/** A step's run as a result; a step that threw still ends (and its pause with it). */
function settledStep(params: StepParams, run: ReturnType<typeof runStep>): Promise<StepResultOf> {
  return run.then(
    (r) => (json: boolean) => stepRunResult(params, r, json),
    (error: unknown) => (json: boolean) => errorResult(`the person step failed: ${(error as Error).message}`, json),
  );
}

/** A passkey prompt's step ended: the passkey note this call carries says how. */
function passkeyStepResult(json: boolean): ToolResult {
  const text = "The person step for the page's passkey prompt has ended; the passkey section says how it went.";
  return {
    content: [{ type: "text", text: json ? JSON.stringify({ ended: true }, null, 2) : `### Person step\n${text}` }],
  };
}

/** Progress for a call that waits for a step, as a client that asked for it hears it. */
function stepProgress(progress: Progress): (elapsedMs: number) => void {
  return (ms) => progress(ms, `Waiting for the person (${formatPause(ms)})`);
}

/** Why the person cannot see a headless Chrome now, or undefined when the live view shows it. */
export function unseenReason(live: { viewerCount: number } | undefined, id: string | undefined): string | undefined {
  const b = names().browser;
  if (live && live.viewerCount > 0) return undefined;
  if (live && id)
    return `Chrome runs without a window here, so the person sees the page only in the live view, and it is not open. Ask the person to run \`${b} live ${id}\` (it opens the view in their browser), then call ${HUMAN_STEP_TOOL} again.`;
  const start = id
    ? `\`${b} set ${id} --live true\` and a new session, then \`${b} live ${id}\``
    : "an identity with the live view on";
  return `Chrome runs without a window here (--headless) and the live view is off, so the person cannot see the page. Ask the person to run the browser with a window (start turno-browser-mcp without --headless), or to turn the live view on (${start}), then call ${HUMAN_STEP_TOOL} again.`;
}

/** A result with the page snapshot of each of its text parts compacted (`snapshot-compact.ts`). */
function compactResult(result: ToolResult): ToolResult {
  let changed = false;
  const content = result.content.map((part) => {
    if (part.type !== "text") return part;
    const text = (part as { text: string }).text;
    const compact = compactResultText(text);
    if (compact === text) return part;
    changed = true;
    return { ...part, text: compact };
  });
  return changed ? { ...result, content } : result;
}
