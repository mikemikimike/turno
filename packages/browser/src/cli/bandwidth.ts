import { Exit, type Io, JSON_FLAG, bool, emit, fail, jsonOutput, parseFlags, str, style } from "turno-core/cli";
import { tildify } from "turno-core/paths";
import { bandwidthReport } from "../bandwidth.js";
import type { Ctx } from "./context.js";

export const BANDWIDTH_JSON = jsonOutput(["id", "file", "from", "to", "requests", "sent", "received", "hosts"]);

const UNITS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };

/** Milliseconds of a window like `30m`, `24h` or `7d`; undefined when it is not one. */
function windowMs(value: string): number | undefined {
  const m = /^(\d+)(m|h|d)$/.exec(value.trim());
  return m && Number(m[1]) > 0 ? Number(m[1]) * UNITS[m[2]!]! : undefined;
}

function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export const BANDWIDTH_DETAILS = `Bytes the identity's browser moved per host over a window (--since, 24h by default; minutes,
hours or days: 30m, 24h, 7d): requests, sent and received, the busiest host first. Received
counts the bytes of each response as they came over the connection (headers plus the compressed
body), which is what a proxy billed by the gigabyte charges for; a response from Chrome's cache
or the identity's resource cache is not counted. A download counts its file, a WebSocket the
payload of its frames. Not seen: a request cut before it finished (a stream left by a
navigation, a download cancelled half way), TLS and proxy overhead, and Chrome's own traffic
outside the pages, so a counting proxy reads more: a little on ordinary pages, much more where
large transfers are cut off. The server and the login window write the counts as they go, a
couple of seconds behind, to bandwidth.jsonl in the identity's state folder.`;

/** `bandwidth <id> [--since <window>] [--json]`. */
export function bandwidth(c: Ctx, args: string[], io: Io, checkId: (id: string | undefined) => string): number {
  const p = parseFlags(args, { since: { type: "string" }, ...JSON_FLAG }, 1);
  const id = checkId(p.positionals[0]?.replace(/^browser:/, ""));
  if (!c.api.identityExists(id, io.env))
    return fail(`identity "${id}" does not exist (${c.names.identity("add", id)})`);
  const since = str(p, "since") ?? "24h";
  const span = windowMs(since);
  if (span === undefined) return fail(`--since takes a window like 30m, 24h or 7d, not "${since}"`);
  const now = Date.now();
  const report = bandwidthReport(id, io.env, now - span, now);
  if (bool(p, "json")) {
    emit(io, p, BANDWIDTH_JSON, { id: `browser:${id}`, ...report, file: tildify(report.file, io.env) });
    return Exit.ok;
  }
  const s = style(io);
  io.out(s.header(`browser:${id}, last ${since}`));
  if (!report.hosts.length) {
    io.out(`  ${s.muted("no bytes counted in this window")}`);
    return Exit.ok;
  }
  const head = ["host", "requests", "received", "sent"].map((h) => s.muted(h));
  const rows = report.hosts.map((h) => [h.host, String(h.requests), bytes(h.received), bytes(h.sent)]);
  const total = [s.bold("total"), String(report.requests), bytes(report.received), bytes(report.sent)];
  const right = { align: "right" as const };
  for (const l of s.table([head, ...rows, total], { columns: [{}, right, right, right] })) io.out(l);
  return Exit.ok;
}
