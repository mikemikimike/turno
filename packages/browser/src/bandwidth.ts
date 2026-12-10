import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Download, Page, Request, WebSocket } from "patchright-core";
import { identityStateDir } from "./ids.js";

/**
 * Bytes each identity moved per host, for a proxy billed by the gigabyte or a slow line. The
 * server (and the `turno-browser login` window) counts, for its browser context:
 *
 * - each finished request: its headers and body sent, and the response's bytes received as they
 *   came over the connection (Playwright's response headers size plus body size, which is
 *   Chrome's encoded data length: the compressed body). A response from Chrome's cache or from
 *   the identity's resource cache moved nothing and is not counted;
 * - each download, by the size of the file once it completes;
 * - each WebSocket, by the payload of the frames it sent and received.
 *
 * Not counted: a request cut before it finished (a video or a stream left by a navigation, a
 * download cancelled half way), whose bytes Playwright does not report; frame headers of a
 * WebSocket; TLS and proxy overhead; and Chrome's own traffic outside the pages (component
 * updates). A counting proxy therefore reads more, by little on ordinary pages and by much more
 * where large transfers are cut off.
 *
 * The counts go to `bandwidth.jsonl` in the identity's state folder, one line per host and
 * minute in which it moved bytes (`turno-browser bandwidth <id>` sums them over a window).
 */

export interface BandwidthLine {
  /** Start of the minute, ISO. */
  ts: string;
  host: string;
  requests: number;
  sent: number;
  received: number;
}

interface HostBandwidth {
  host: string;
  requests: number;
  sent: number;
  received: number;
}

export interface BandwidthReport {
  file: string;
  /** Start of the window, ISO (the start of its first minute). */
  from: string;
  to: string;
  requests: number;
  sent: number;
  received: number;
  /** Most bytes first. */
  hosts: HostBandwidth[];
}

/** The log keeps about this many bytes; older lines go first. */
const MAX_BYTES = 8 * 1024 * 1024;
const MINUTE = 60_000;
/** Counts reach the log this long after the request that made them, at most. */
const FLUSH_MS = 2_000;

/** The host of an http(s) URL; undefined for any other scheme. */
function hostOf(url: string): string | undefined {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.hostname : undefined;
  } catch {
    return undefined;
  }
}

export function bandwidthPath(id: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(identityStateDir(id, env), "bandwidth.jsonl");
}

/** Counts a browser context's requests per host and minute, and writes them to the identity's log. */
export class BandwidthMeter {
  private pending = new Map<string, BandwidthLine>();
  private timer: NodeJS.Timeout | undefined;
  private closed = false;

  constructor(
    private readonly id: string,
    private readonly env: NodeJS.ProcessEnv,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Counts every request of `context` that finishes, and the downloads and WebSockets of its
   * pages; `local` says which requests moved nothing (a cache's).
   */
  attach(context: BrowserContext, local: (request: Request) => boolean = () => false): this {
    context.on("requestfinished", (request: Request) => {
      if (this.closed || local(request)) return;
      void this.count(request).catch(() => {});
    });
    const watch = (page: Page) => {
      page.on("download", (download: Download) => void this.countDownload(download).catch(() => {}));
      page.on("websocket", (ws: WebSocket) => this.countSocket(ws));
    };
    for (const page of context.pages()) watch(page);
    context.on("page", watch);
    return this;
  }

  /** A download's bytes, once its file is complete; a failed or cancelled one counts nothing. */
  private async countDownload(download: Download): Promise<void> {
    const host = hostOf(download.url());
    if (!host) return;
    const path = await download.path();
    this.add(host, 0, statSync(path).size);
  }

  /** A WebSocket's frame payloads, sent and received, as one request of its host per minute. */
  private countSocket(ws: WebSocket): void {
    const url = ws.url().replace(/^ws/, "http");
    const host = hostOf(url);
    if (!host) return;
    const size = (payload: string | Buffer) =>
      typeof payload === "string" ? Buffer.byteLength(payload) : payload.length;
    let first = true;
    const frame = (sent: number, received: number) => {
      this.add(host, sent, received, first ? 1 : 0);
      first = false;
    };
    ws.on("framesent", ({ payload }) => frame(size(payload), 0));
    ws.on("framereceived", ({ payload }) => frame(0, size(payload)));
  }

  private async count(request: Request): Promise<void> {
    const host = hostOf(request.url());
    if (!host) return;
    const sizes = await request.sizes();
    // Playwright computes the body size as Chrome's encodedDataLength less the headers, so the
    // sum is what came over the connection.
    const received = sizes.responseHeadersSize + sizes.responseBodySize;
    // Chrome reports no transfer for a response its cache served.
    if (received <= 0) return;
    this.add(host, sizes.requestHeadersSize + sizes.requestBodySize, received);
  }

  /** Adds bytes of `requests` requests (one by default) to its host's current minute. */
  add(host: string, sent: number, received: number, requests = 1): void {
    if (this.closed) return;
    const minute = Math.floor(this.now() / MINUTE) * MINUTE;
    const key = `${minute}\u0000${host}`;
    const line = this.pending.get(key) ?? {
      ts: new Date(minute).toISOString(),
      host,
      requests: 0,
      sent: 0,
      received: 0,
    };
    line.requests += requests;
    line.sent += Math.max(0, sent);
    line.received += Math.max(0, received);
    this.pending.set(key, line);
    if (!this.timer) {
      this.timer = setTimeout(() => this.flush(), FLUSH_MS);
      this.timer.unref();
    }
  }

  /** Writes what was counted since the last flush. */
  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.pending.size) return;
    const lines = [...this.pending.values()];
    this.pending.clear();
    const file = bandwidthPath(this.id, this.env);
    try {
      mkdirSync(identityStateDir(this.id, this.env), { recursive: true, mode: 0o700 });
      appendFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(""), { mode: 0o600 });
      if (statSync(file).size > MAX_BYTES) {
        const kept = readFileSync(file, "utf8").trim().split("\n");
        writeFileSync(file, `${kept.slice(Math.floor(kept.length / 2)).join("\n")}\n`, { mode: 0o600 });
      }
    } catch (err) {
      process.stderr.write(`turno-browser: could not write ${file}: ${(err as Error).message}\n`);
    }
  }

  /** Writes what is left and stops counting. */
  close(): void {
    this.flush();
    this.closed = true;
  }
}

function isLine(v: unknown): v is BandwidthLine {
  const l = v as Partial<BandwidthLine> | null;
  return (
    typeof l === "object" &&
    l !== null &&
    typeof l.ts === "string" &&
    typeof l.host === "string" &&
    typeof l.requests === "number" &&
    typeof l.sent === "number" &&
    typeof l.received === "number"
  );
}

/** The bytes per host of the minutes that start at or after `since` (ms). */
export function bandwidthReport(
  id: string,
  env: NodeJS.ProcessEnv,
  since: number,
  now: number = Date.now(),
): BandwidthReport {
  const file = bandwidthPath(id, env);
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const from = Math.floor(since / MINUTE) * MINUTE;
  const hosts = new Map<string, HostBandwidth>();
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    let line: unknown;
    try {
      line = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!isLine(line)) continue;
    const t = Date.parse(line.ts);
    if (!(t >= from) || t > now) continue;
    const h = hosts.get(line.host) ?? { host: line.host, requests: 0, sent: 0, received: 0 };
    h.requests += line.requests;
    h.sent += line.sent;
    h.received += line.received;
    hosts.set(line.host, h);
  }
  const list = [...hosts.values()].sort((a, b) => b.sent + b.received - (a.sent + a.received));
  return {
    file,
    from: new Date(from).toISOString(),
    to: new Date(now).toISOString(),
    requests: list.reduce((n, h) => n + h.requests, 0),
    sent: list.reduce((n, h) => n + h.sent, 0),
    received: list.reduce((n, h) => n + h.received, 0),
    hosts: list,
  };
}
