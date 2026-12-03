import { describe, expect, it } from "vitest";
import {
  argmax,
  bits,
  bucketLabels,
  configLabel,
  daysShares,
  sessionLabel,
  strengthLabel,
  wfColumn,
  type ResearchSession,
} from "./research";

const session = (over: Partial<ResearchSession> = {}): ResearchSession => ({
  journal: "btc_2026-10-18_0350.odj",
  start_ms: Date.UTC(2026, 9, 18, 3, 50, 12),
  minutes: 60,
  trades: 8,
  option_minutes: 54_000,
  trades_by_days: [4, 2, 0, 2],
  ...over,
});

describe("research", () => {
  it("labels buckets from lower edges, the last open-ended", () => {
    expect(bucketLabels([0, 1, 2, 64, null], 1, "d")).toEqual(["0–1d", "1–2d", "2–64d", "64d+"]);
    expect(bucketLabels([0, 0.02, 0.05, 0.2, null], 100, "%")).toEqual(["0–2%", "2–5%", "5–20%", "20%+"]);
  });
  it("labels sessions by their UTC start, or the journal without one", () => {
    expect(sessionLabel(session())).toBe("Oct 18 03:50");
    expect(sessionLabel(session({ start_ms: null }))).toBe("btc_2026-10-18_0350.odj");
  });
  it("shares a session's bucketed trades by days to expiry, zero without trades", () => {
    expect(daysShares(session())).toEqual([0.5, 0.25, 0, 0.25]);
    expect(daysShares(session({ trades: 9 }))).toEqual([0.5, 0.25, 0, 0.25]);
    expect(daysShares(session({ trades: 0, trades_by_days: [0, 0] }))).toEqual([0, 0]);
  });
  it("signs bits per trade with a real minus and no negative zero", () => {
    expect(bits(0.8213)).toBe("+0.82");
    expect(bits(-1.07)).toBe("−1.07");
    expect(bits(-0.001)).toBe("0.00");
    expect(bits(null)).toBe("–");
    expect(bits(NaN)).toBe("–");
  });
  it("finds the best column", () => {
    expect(argmax([0.48, 1.3, 1.16])).toBe(1);
    expect(argmax([])).toBe(-1);
  });
  it("finds walk-forward columns by kind and shrink", () => {
    const names = ["last/0", "last/1000", "pooled/0", "pooled/1000"];
    expect(wfColumn(names, "pooled", 1000)).toBe(3);
    expect(wfColumn(names, "last", 0)).toBe(0);
    expect(wfColumn(names, "last", 300)).toBe(-1);
    expect(wfColumn(["last", "pooled"], "pooled", 0)).toBe(1);
  });
  it("labels strengths and configs", () => {
    expect(strengthLabel(null)).toBe("prior only");
    expect(strengthLabel(0)).toBe("0 (now only)");
    expect(strengthLabel(10)).toBe("10");
    expect(configLabel("prior.json")).toBe("prior");
  });
});
