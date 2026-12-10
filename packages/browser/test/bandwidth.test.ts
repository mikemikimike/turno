import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BandwidthMeter, bandwidthPath, bandwidthReport } from "../src/bandwidth.js";
import { type Sandbox, sandbox } from "./helpers/sandbox.js";

let sb: Sandbox;
beforeEach(() => {
  sb = sandbox();
});
afterEach(() => sb.cleanup());

describe("the bandwidth log", () => {
  it("sums each host's bytes per minute, and reports a window with the busiest host first", () => {
    let now = Date.parse("2026-12-10T12:00:10Z");
    const meter = new BandwidthMeter("school", sb.env, () => now);
    meter.add("www.example.com", 500, 20_000);
    meter.add("cdn.example.net", 300, 90_000);
    meter.add("www.example.com", 400, 1_000);
    meter.flush();
    now = Date.parse("2026-12-10T13:30:00Z");
    meter.add("www.example.com", 100, 5_000);
    meter.close();
    // Closed: nothing more is counted.
    meter.add("www.example.com", 1, 1);
    meter.flush();

    const lines = readFileSync(bandwidthPath("school", sb.env), "utf8").trim().split("\n");
    expect(lines.map((l) => JSON.parse(l))).toEqual([
      { ts: "2026-12-10T12:00:00.000Z", host: "www.example.com", requests: 2, sent: 900, received: 21_000 },
      { ts: "2026-12-10T12:00:00.000Z", host: "cdn.example.net", requests: 1, sent: 300, received: 90_000 },
      { ts: "2026-12-10T13:30:00.000Z", host: "www.example.com", requests: 1, sent: 100, received: 5_000 },
    ]);

    const all = bandwidthReport("school", sb.env, 0, now);
    expect(all.hosts.map((h) => h.host)).toEqual(["cdn.example.net", "www.example.com"]);
    expect(all).toMatchObject({ requests: 4, sent: 1_300, received: 116_000 });
    expect(all.hosts[1]).toEqual({ host: "www.example.com", requests: 3, sent: 1_000, received: 26_000 });

    const lastHour = bandwidthReport("school", sb.env, now - 3_600_000, now);
    expect(lastHour).toMatchObject({ from: "2026-12-10T12:30:00.000Z", requests: 1, received: 5_000 });
    expect(lastHour.hosts).toEqual([{ host: "www.example.com", requests: 1, sent: 100, received: 5_000 }]);
  });

  it("reports nothing for an identity that never moved a byte", () => {
    expect(bandwidthReport("fresh", sb.env, 0)).toMatchObject({ requests: 0, sent: 0, received: 0, hosts: [] });
  });
});
