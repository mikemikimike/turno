import { answers, knownSilent, type ProbeFrame } from "./frame-answer.js";
import type { UpstreamTab } from "./upstream.js";

/**
 * The wait after an action, per tab. Playwright's MCP tools wait the same way after every click,
 * key press or typed text (`waitForCompletion`): they sleep `settle` (500 ms by default), wait for
 * the requests the action started (up to 5 s, or for `load` up to 10 s after a navigation), and
 * sleep `settle` again when there were any. On a page that reacts at once, most of a click is
 * that sleep.
 *
 * This wait ends as soon as the page is done with the action:
 *
 * - the requests the action started have finished, and none started for `GRACE_MS`, or none
 *   started at all in that window;
 * - after a navigation of the top document, it has committed and reached `DOMContentLoaded`;
 * - no element, attribute or text of the page changed for two animation frames.
 *
 * The ceiling is the longest `waitForCompletion` can ever wait, not what it would have waited on
 * this page: `settle`, the request cap and `settle` again whenever the action started requests.
 * After a navigation that is one `settle` longer than upstream, which returns at `load`. A page
 * whose DOM changes on every frame never looks still, so its wait runs to the ceiling.
 * A request counts as the action's when it starts within `settle` of it, as upstream counts
 * them, so a page that polls in the background does not hold the wait open.
 *
 * The DOM check runs in patchright's utility world (an isolated world), never in the page's own:
 * the page sees no global, no element and no wrapped function, and the observer is gone when the
 * check returns. On a Playwright page it runs in the page's world, and leaves nothing there either.
 *
 * Every wait ends with a `SettleReport`: how long it took after the action, and whether the page
 * was done (`settled`) or the ceiling came first (`unsettled`, with what was still going: the
 * requests, the load of a navigation, or the DOM). `settleAfter` takes the timings as options and
 * a list of requests to leave out (analytics beacons); the MCP server uses the defaults and puts
 * the report of each action under `turno.wait` in a JSON result.
 */

/** How long after the action (or its last request) a new request still counts as its. */
const GRACE_MS = 100;
/** Upstream's cap on the requests of an action, and on `load` after a navigation. */
const REQUEST_CAP_MS = 5_000;
const NAVIGATION_CAP_MS = 10_000;
/** Animation frames without a DOM change that make the page still. */
const QUIET_FRAMES = 2;
/** Frames whose DOM the check watches: the top one first. Pages with dozens of ad frames stay cheap. */
const MAX_FRAMES = 8;
/** The longest the wait sleeps without looking at the tab again. */
const POLL_MS = 50;
/** The resource types upstream waits to finish (body read), not only to answer. */
const FINISHED_TYPES = new Set(["document", "stylesheet", "script", "xhr", "fetch"]);

const INSTALLED = Symbol.for("turno.adaptiveWait");
/** Playwright's MCP default for `settle`. */
const DEFAULT_SETTLE_MS = 500;

/**
 * The parts of a Playwright or patchright `Page` the wait uses, so a page of either library fits
 * without a cast.
 */
export interface SettlePage {
  on(event: "request", listener: (request: SettleRequest) => void): unknown;
  on(event: "framenavigated", listener: (frame: SettleFrame) => void): unknown;
  on(event: "close", listener: () => void): unknown;
  off(event: "request", listener: (request: SettleRequest) => void): unknown;
  off(event: "framenavigated", listener: (frame: SettleFrame) => void): unknown;
  off(event: "close", listener: () => void): unknown;
  mainFrame(): SettleFrame;
  frames(): SettleFrame[];
  isClosed(): boolean;
  waitForLoadState(state: "domcontentloaded", options: { timeout: number }): Promise<unknown>;
}

/** The parts of a frame the wait uses. */
export interface SettleFrame {
  evaluate(
    fn: (arg: { frames: number; maxMs: number }) => Promise<boolean>,
    arg: { frames: number; maxMs: number },
    options?: undefined,
    isolatedContext?: boolean,
  ): Promise<unknown>;
}

/** The parts of a request the wait uses. */
export interface SettleRequest {
  url(): string;
  isNavigationRequest(): boolean;
  frame(): SettleFrame;
  resourceType(): string;
  response(): Promise<{ finished(): Promise<unknown> } | null>;
}

export interface SettleOptions {
  /**
   * Playwright's `settle`, in milliseconds (500 by default): a request that starts this long
   * after the action is not its, and the ceiling of the wait is counted from it.
   */
  settle?: number;
  /** How long after the action, or its last request, a new request still counts as its (100 ms by default, never past `settle`). */
  graceMs?: number;
  /** The longest wait for the action's requests, after `settle` (5,000 ms by default; `settle` again comes after it). */
  requestCapMs?: number;
  /** The same after a navigation of the top document, for its `load` (10,000 ms by default). */
  navigationCapMs?: number;
  /**
   * The ceiling when the action started no request (`settle` by default): how long the DOM may
   * keep changing before the wait gives up. Raise it for a page that animates after a click.
   */
  quietCapMs?: number;
  /** Animation frames without a DOM change that make the page still (2 by default). */
  quietFrames?: number;
  /**
   * Requests left out of the wait, by URL: a string matches anywhere in it, a RegExp as it is.
   * `TELEMETRY_REQUESTS` is a starting list of analytics and beacon hosts.
   */
  ignoreRequests?: readonly (string | RegExp)[];
  /** Ends the wait early once aborted. The action's result still comes back. */
  signal?: AbortSignal;
  /** Called once the wait ends with how it ended. Not called when the action throws. */
  onReport?: (report: SettleReport) => void;
}

/** How one wait after an action ended. */
export interface SettleReport {
  /** Milliseconds from the end of the action to the end of the wait. */
  ms: number;
  /**
   * `settled`: the page was done with the action. `unsettled`: the ceiling came first.
   * `stopped`: the signal (or, in the MCP server, a dialog) ended it. `closed`: the page closed.
   */
  outcome: "settled" | "unsettled" | "stopped" | "closed";
  /** When unsettled, what was still going: the action's requests, a navigation's load, or the DOM. */
  cause?: "requests" | "load" | "dom";
  /** The ceiling the wait had in the end, in milliseconds from the end of the action. */
  ceilingMs: number;
  /** Requests counted as the action's. */
  requests: number;
  /** Requests `ignoreRequests` left out. */
  ignored: number;
  /** The action's requests still open when the wait ended. */
  pending: number;
  /** True when the action navigated the top document. */
  navigated: boolean;
}

/**
 * A starting list of analytics, tag manager, error reporting and beacon requests, for
 * `ignoreRequests`: they answer late or never, and a page's state does not wait for them. Not
 * exhaustive; a site's own beacon path needs a pattern of its own.
 */
export const TELEMETRY_REQUESTS: readonly RegExp[] = Object.freeze([
  /^https?:\/\/([^/]+\.)?google-analytics\.com\//,
  /^https?:\/\/([^/]+\.)?analytics\.google\.com\//,
  /^https?:\/\/([^/]+\.)?googletagmanager\.com\//,
  /^https?:\/\/([^/]+\.)?doubleclick\.net\//,
  /^https?:\/\/([^/]+\.)?facebook\.(com|net)\/(tr|signals)\b/,
  /^https?:\/\/([^/]+\.)?hotjar\.(com|io)\//,
  /^https?:\/\/([^/]+\.)?clarity\.ms\//,
  /^https?:\/\/([^/]+\.)?segment\.(io|com)\//,
  /^https?:\/\/([^/]+\.)?nr-data\.net\//,
  /^https?:\/\/([^/]+\.)?sentry\.io\//,
  /^https?:\/\/bat\.bing\.com\//,
  // Dynatrace RUM beacons, served from the site's own host.
  /^https?:\/\/[^/]+\/rb_[0-9a-z]+(\?|$)/i,
]);

/** The timings of one wait, checked. */
interface Timings {
  settle: number;
  grace: number;
  requestCap: number;
  navigationCap: number;
  quietCap: number;
  quietFrames: number;
  ignore: readonly (string | RegExp)[];
}

function timing(name: string, value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < 0)
    throw new RangeError(`settleAfter: ${name} must be a number of milliseconds, 0 or more, not ${value}`);
  return value;
}

function timingsOf(options: SettleOptions, settle: number): Timings {
  const quietFrames = options.quietFrames ?? QUIET_FRAMES;
  if (!Number.isInteger(quietFrames) || quietFrames < 1)
    throw new RangeError(`settleAfter: quietFrames must be a whole number, 1 or more, not ${quietFrames}`);
  return {
    settle,
    grace: timing("graceMs", options.graceMs, GRACE_MS),
    requestCap: timing("requestCapMs", options.requestCapMs, REQUEST_CAP_MS),
    navigationCap: timing("navigationCapMs", options.navigationCapMs, NAVIGATION_CAP_MS),
    quietCap: timing("quietCapMs", options.quietCapMs, settle),
    quietFrames,
    ignore: options.ignoreRequests ?? [],
  };
}

/**
 * Runs `action` on `page` and waits until the page is done with it: the requests it started
 * finished, a navigation reached `DOMContentLoaded`, and the DOM was still for two animation
 * frames, or the ceiling passed (the longest Playwright's MCP tools wait after an action). The
 * action's result comes back; its error is thrown at once, without a wait. `onReport` hears how
 * the wait ended. A timing that is negative or not a number is an error, before the action runs.
 */
export async function settleAfter<T>(
  page: SettlePage,
  action: () => Promise<T>,
  options: SettleOptions = {},
): Promise<T> {
  const { signal, onReport } = options;
  const timings = timingsOf(options, timing("settle", options.settle, DEFAULT_SETTLE_MS));
  return await settleWith(page, timings, action, () => signal?.aborted === true, onReport);
}

/**
 * Gives one of upstream's tabs the adaptive wait in place of `waitForCompletion`. The method is
 * set on the tab itself, so every tool that waits (and every view of the tab the input layers
 * hand out) uses it. Idempotent.
 */
export function installAdaptiveWait(tab: UpstreamTab, onReport?: (report: SettleReport) => void): void {
  const marked = tab as unknown as Record<symbol, boolean>;
  if (marked[INSTALLED]) return;
  marked[INSTALLED] = true;
  tab.waitForCompletion = async (callback) => {
    await tab._initializedPromise;
    await tab._raceAgainstModalStates(() =>
      settleWith(
        tab.page,
        timingsOf({}, Math.max(0, tab.context.config.timeouts?.settle ?? DEFAULT_SETTLE_MS)),
        callback,
        () => tab.modalStates().length > 0,
        onReport,
      ),
    );
  };
}

/** Runs `callback` (the action) and waits for the page to be done with it, or for `stop`. */
async function settleWith<T>(
  page: SettlePage,
  timings: Timings,
  callback: () => Promise<T>,
  stop: () => boolean,
  onReport?: (report: SettleReport) => void,
): Promise<T> {
  const watch = new ActionWatch(page, timings);
  let result: T;
  try {
    result = await callback();
  } catch (error) {
    watch.dispose();
    throw error;
  }
  let report: SettleReport;
  try {
    report = await watch.done(stop);
  } finally {
    watch.dispose();
  }
  onReport?.(report);
  return result;
}

/** The requests and navigations of one action, from its start until its wait ends. */
class ActionWatch {
  private actionEnd = 0;
  private readonly pending = new Set<SettleRequest>();
  private lastRequest = -1;
  private tracked = 0;
  private ignored = 0;
  /** What the wait is waiting for now, so a wait the ceiling ends can say what was still going. */
  private phase: "requests" | "load" | "dom" = "requests";
  /** Bumped on every request that starts or ends and every commit: a DOM check older than it is stale. */
  private activity = 0;
  private navigated = false;
  private committed = false;
  private wake: (() => void) | undefined;
  private readonly onRequest = (request: SettleRequest) => this.request(request);
  private readonly onNavigated = (frame: SettleFrame) => {
    if (frame !== this.page.mainFrame()) return;
    this.committed = true;
    this.bump();
  };
  private readonly onClose = () => this.bump();

  private readonly settle: number;

  constructor(
    private readonly page: SettlePage,
    private readonly timings: Timings,
  ) {
    this.settle = timings.settle;
    page.on("request", this.onRequest);
    page.on("framenavigated", this.onNavigated);
    page.on("close", this.onClose);
  }

  dispose(): void {
    this.page.off("request", this.onRequest);
    this.page.off("framenavigated", this.onNavigated);
    this.page.off("close", this.onClose);
    this.wake?.();
  }

  private bump(): void {
    this.activity++;
    const wake = this.wake;
    this.wake = undefined;
    wake?.();
  }

  private request(request: SettleRequest): void {
    const now = performance.now();
    // Started too long after the action: the page's own traffic, as upstream sees it.
    if (this.actionEnd && now > this.actionEnd + this.settle) return;
    if (this.timings.ignore.length) {
      const url = request.url();
      if (this.timings.ignore.some((p) => (typeof p === "string" ? url.includes(p) : p.test(url)))) {
        this.ignored++;
        return;
      }
    }
    this.tracked++;
    this.lastRequest = now;
    this.pending.add(request);
    if (request.isNavigationRequest() && request.frame() === this.page.mainFrame()) this.navigated = true;
    // A navigation counts once it is answered: its document is waited for through
    // DOMContentLoaded after the commit, and one that turns into a download never finishes.
    const answered =
      FINISHED_TYPES.has(request.resourceType()) && !request.isNavigationRequest()
        ? request.response().then((r) => r?.finished())
        : request.response();
    void answered
      .catch(() => {})
      .then(() => {
        this.pending.delete(request);
        this.bump();
      });
    this.bump();
  }

  /** The time upstream's wait would end by at the latest, from what the action started so far. */
  private ceiling(): number {
    const t = this.timings;
    if (!this.tracked) return this.actionEnd + t.quietCap;
    return this.actionEnd + this.settle + (this.navigated ? t.navigationCap : t.requestCap) + this.settle;
  }

  /** The requests are done: none pending and none started in the last `GRACE_MS` (capped by `settle`). */
  private networkDone(now: number): boolean {
    if (this.pending.size) return false;
    const grace = Math.min(this.timings.grace, this.settle);
    const since = Math.max(this.actionEnd, this.lastRequest);
    return now >= since + grace || now >= this.actionEnd + this.settle;
  }

  /** Resolves on the next request event or commit, or after `ms`. */
  private next(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => {
          this.wake = undefined;
          resolve();
        },
        Math.max(0, ms),
      );
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  /** Resolves with `promise`, or with undefined once `stop` holds (checked every `POLL_MS`). */
  private async until<R>(promise: Promise<R>, stop: () => boolean): Promise<R | undefined> {
    let timer: ReturnType<typeof setInterval> | undefined;
    const stopped = new Promise<undefined>((resolve) => {
      timer = setInterval(() => {
        if (stop()) resolve(undefined);
      }, POLL_MS);
    });
    try {
      return await Promise.race([promise, stopped]);
    } finally {
      clearInterval(timer);
    }
  }

  /** How the wait ends now: closed, stopped, at the ceiling, or not yet (undefined). */
  private ended(halt: () => boolean): SettleReport["outcome"] | undefined {
    if (this.page.isClosed()) return "closed";
    if (halt()) return "stopped";
    if (performance.now() >= this.ceiling()) return "unsettled";
    return undefined;
  }

  /**
   * What was still going at the ceiling: the action's open requests, else what the wait was on.
   * Between requests (none open, a new one may still come) the DOM check is what runs.
   */
  private cause(): NonNullable<SettleReport["cause"]> {
    if (this.pending.size) return "requests";
    return this.phase === "requests" ? "dom" : this.phase;
  }

  private report(outcome: SettleReport["outcome"]): SettleReport {
    const unsettled = outcome === "unsettled";
    return {
      ms: Math.round(performance.now() - this.actionEnd),
      outcome,
      ...(unsettled ? { cause: this.cause() } : {}),
      ceilingMs: Math.round(this.ceiling() - this.actionEnd),
      requests: this.tracked,
      ignored: this.ignored,
      pending: this.pending.size,
      navigated: this.navigated,
    };
  }

  /** Waits until the action's work is done, the ceiling passes, or `halt` holds, and says which. */
  async done(halt: () => boolean): Promise<SettleReport> {
    this.actionEnd = performance.now();
    const stop = () => this.ended(halt) !== undefined;
    const end = (): SettleReport => this.report(this.ended(halt) ?? "unsettled");
    while (!stop()) {
      // The DOM check runs while the network settles: on a page that reacts at once both end
      // within a few frames.
      const before = this.activity;
      this.phase = "requests";
      const dom = domQuiet(this.page, Math.max(0, this.ceiling() - performance.now()), this.timings.quietFrames);
      while (!stop() && !this.networkDone(performance.now())) {
        const now = performance.now();
        const grace = Math.min(this.timings.grace, this.settle);
        const graceEnd = Math.min(Math.max(this.actionEnd, this.lastRequest) + grace, this.actionEnd + this.settle);
        // In slices, so a dialog that opens meanwhile (upstream answers the call at once) ends it too.
        await this.next(Math.min(POLL_MS, (this.pending.size ? this.ceiling() : graceEnd) - now));
      }
      if (stop()) return end();
      if (this.committed) {
        this.phase = "load";
        await this.until(
          this.page
            .waitForLoadState("domcontentloaded", { timeout: Math.max(1, this.ceiling() - performance.now()) })
            .catch(() => {}),
          stop,
        );
        this.committed = false;
        this.bump();
      }
      this.phase = "dom";
      const quiet = await this.until(dom, stop);
      if (stop()) return end();
      // Still for two frames, with nothing started or finished since the check began.
      if (quiet === "quiet" && this.activity === before && this.networkDone(performance.now()))
        return this.report("settled");
      // The page was busy until the ceiling (an endless animation).
      if (quiet === "busy") return this.report("unsettled");
      if (quiet === "gone") await this.next(16);
    }
    return end();
  }
}

/**
 * Runs in the utility world of a frame: resolves `true` once no node of the document (or of an
 * open shadow root in it) changed for `frames` animation frames, `false` at `maxMs`. A hidden
 * page renders no frames, so it counts 16 ms timer ticks instead. Self-contained, as Playwright
 * serializes it.
 */
function stillFor({ frames, maxMs }: { frames: number; maxMs: number }): Promise<boolean> {
  return new Promise((resolve) => {
    let dirty = false;
    let calm = 0;
    const observer = new MutationObserver(() => {
      dirty = true;
    });
    const options = { subtree: true, childList: true, attributes: true, characterData: true };
    const roots: Node[] = [document];
    while (roots.length) {
      const root = roots.pop() as Node;
      observer.observe(root, options);
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const shadow = (n as Element).shadowRoot;
        if (shadow) roots.push(shadow);
      }
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (still: boolean) => {
      observer.disconnect();
      clearTimeout(timer);
      resolve(still);
    };
    timer = setTimeout(() => finish(false), maxMs);
    const tick = () => {
      if (dirty) {
        dirty = false;
        calm = 0;
      } else calm++;
      if (calm >= frames) finish(true);
      else next();
    };
    const next = () => {
      if (document.visibilityState === "hidden") setTimeout(tick, 16);
      else requestAnimationFrame(tick);
    };
    next();
  });
}

/**
 * Whether the page's frames are still: `quiet` when every watched frame was still for two frames,
 * `busy` when one kept changing until `maxMs`, `gone` when a check could not run (a navigation
 * replaced the document).
 */
async function domQuiet(
  page: SettlePage,
  maxMs: number,
  quietFrames: number = QUIET_FRAMES,
): Promise<"quiet" | "busy" | "gone"> {
  if (page.isClosed()) return "gone";
  // A child frame that does not answer a trivial script (`frame-answer.ts`) is not asked again.
  const frames = page
    .frames()
    .filter((f, i) => i === 0 || !knownSilent(f as unknown as ProbeFrame))
    .slice(0, MAX_FRAMES);
  const arg = { frames: quietFrames, maxMs: Math.max(1, Math.round(maxMs)) };
  const looks = await Promise.all(
    frames.map(async (frame, i) => {
      try {
        // The fourth argument is patchright's: true runs it in the utility world.
        const check = frame.evaluate(stillFor, arg, undefined, true).then((still) => (still ? "quiet" : "busy"));
        if (i === 0) return await check;
        // A child that does not answer within FRAME_ANSWER_MS is silent, and counts as still: a
        // frame whose renderer is busy for good would hold the action until its ceiling.
        const silent = answers(frame as unknown as ProbeFrame).then((ok) =>
          ok ? new Promise<never>(() => {}) : ("quiet" as const),
        );
        check.catch(() => {});
        return await Promise.race([check, silent]);
      } catch {
        // A child frame that went away does not make the page busy; the top document does.
        return i === 0 ? "gone" : "quiet";
      }
    }),
  );
  if (looks.includes("gone")) return "gone";
  return looks.includes("busy") ? "busy" : "quiet";
}
