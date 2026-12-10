import type { Frame, Page } from "patchright-core";

/** What a probe needs of a frame: patchright's `evaluate`, whose fourth argument picks the isolated world. */
export interface ProbeFrame {
  evaluate(fn: () => number, arg: undefined, options: undefined, isolated: boolean): Promise<unknown>;
}

/**
 * Frames that do not answer. A child frame whose renderer is busy for good (a cross-site iframe
 * whose script loops forever runs in its own process, so the page around it keeps working) never
 * answers a script, and everything that reads every frame then waits with it: Playwright's page
 * snapshot retries the frame until its own 30-second timeout, once per snapshot, and a read of
 * the page's fields waits forever. Before such a read, each child frame is asked for a trivial
 * script, in patchright's isolated world so the page sees nothing; one that has not answered
 * within `FRAME_ANSWER_MS` counts as silent. A frame that answers with an error (it is navigating,
 * or it is gone) did answer.
 */

/** How long a child frame has to answer a trivial script. */
export const FRAME_ANSWER_MS = 1_000;

/**
 * The probe still waiting for each frame, and when it was sent: a silent frame is asked once, not
 * once per read, and one already found silent is not waited for again until it answers.
 */
const pending = new WeakMap<object, { asked: Promise<void>; since: number }>();

function probe(frame: ProbeFrame): { asked: Promise<void>; since: number } {
  let entry = pending.get(frame);
  if (!entry) {
    const asked = frame
      .evaluate(() => 1, undefined, undefined, true)
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => pending.delete(frame));
    entry = { asked, since: performance.now() };
    pending.set(frame, entry);
  }
  return entry;
}

/** True when `frame` was asked over `ms` ago and has not answered yet: no need to wait on it again. */
export function knownSilent(frame: ProbeFrame, ms = FRAME_ANSWER_MS): boolean {
  const entry = pending.get(frame);
  return entry !== undefined && performance.now() - entry.since >= ms;
}

/** Whether `frame` answers within `ms` of being asked. */
export async function answers(frame: ProbeFrame, ms = FRAME_ANSWER_MS): Promise<boolean> {
  const { asked, since } = probe(frame);
  const left = since + ms - performance.now();
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), Math.max(0, left));
  });
  try {
    return await Promise.race([asked.then(() => true as const), late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `read()` of a child frame, or `silent` when the frame does not answer a trivial script within
 * `FRAME_ANSWER_MS`: a frame already found silent is not read at all, since the read would wait
 * with it for good.
 */
export async function unlessSilent<T>(frame: ProbeFrame, read: () => Promise<T>, silent: T): Promise<T> {
  if (knownSilent(frame)) return silent;
  const reading = read();
  const quiet = answers(frame).then((ok) => (ok ? new Promise<never>(() => {}) : silent));
  return await Promise.race([reading, quiet]);
}

/** The child frames of `page` that do not answer within `ms`, in page order. */
export async function silentFrames(page: Page, ms = FRAME_ANSWER_MS): Promise<Frame[]> {
  const main = page.mainFrame();
  const children = page.frames().filter((f) => f !== main && !f.isDetached());
  if (!children.length) return [];
  const answered = await Promise.all(children.map((f) => answers(f as unknown as ProbeFrame, ms)));
  return children.filter((_, i) => !answered[i]);
}

/** `frame`'s URL, and its parent's when that is not the page itself: how a note names it. */
export function frameName(frame: Frame): string {
  const url = frame.url() || "about:blank";
  const parent = frame.parentFrame();
  return parent?.parentFrame() ? `${url} (inside ${parent.url() || "about:blank"})` : url;
}

/**
 * How long a page snapshot may take while a frame is silent. Playwright retries the silent frame
 * until the snapshot's timeout and then leaves it empty; the page's own frames answer well within
 * this. When the bounded snapshot runs out all the same (the page itself is that slow), it is
 * taken again as it was asked for.
 */
const SNAPSHOT_WITH_SILENT_FRAME_MS = 2_000;

/**
 * Makes every aria snapshot of `page` (Playwright MCP's `page.ariaSnapshot` and
 * `ariaSnapshotJSON`) ask the child frames first and, when one is silent, take the snapshot with
 * a short timeout, so the silent frame comes out empty instead of holding the result for
 * Playwright's 30 seconds. `onSilent` hears the silent frames of each snapshot that had any.
 * Undone with the returned function.
 */
export function boundSnapshots(page: Page, onSilent: (frames: Frame[]) => void): () => void {
  type Snap = (options?: Record<string, unknown>) => Promise<unknown>;
  const target = page as unknown as { ariaSnapshot: Snap; ariaSnapshotJSON?: Snap };
  const text = target.ariaSnapshot;
  const json = target.ariaSnapshotJSON;
  const bounded =
    (snap: Snap): Snap =>
    async (options) => {
      const silent = await silentFrames(page);
      if (!silent.length) return await snap.call(page, options);
      onSilent(silent);
      const asked =
        typeof options?.timeout === "number" && options.timeout > 0 ? options.timeout : Number.POSITIVE_INFINITY;
      if (asked <= SNAPSHOT_WITH_SILENT_FRAME_MS) return await snap.call(page, options);
      try {
        return await snap.call(page, { ...options, timeout: SNAPSHOT_WITH_SILENT_FRAME_MS });
      } catch (error) {
        if ((error as Error)?.name !== "TimeoutError") throw error;
        return await snap.call(page, options);
      }
    };
  target.ariaSnapshot = bounded(text);
  if (json) target.ariaSnapshotJSON = bounded(json);
  return () => {
    target.ariaSnapshot = text;
    if (json) target.ariaSnapshotJSON = json;
  };
}
