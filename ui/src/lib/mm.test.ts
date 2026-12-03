import { describe, expect, it } from "vitest";
import type { MmStatus } from "../console/mmTypes";
import fixture from "../fixtures/mm_status.json";
import { edgeVol, expiryLabel, limitLevel, limitUse, paramChanges, setCommand, sortedRejects } from "./mm";

const status = fixture as unknown as MmStatus;

describe("edge and limits", () => {
  const q = { ...status.quotes[0]!, theo: 0.05, vega_coin: 0.001, our_bid: 0.048, our_ask: 0.0515 };

  it("measures each side's edge over theo in vol points", () => {
    expect(edgeVol(q, "bid")).toBeCloseTo(2.0);
    expect(edgeVol(q, "ask")).toBeCloseTo(1.5);
  });

  it("has no edge without an order or without vega", () => {
    expect(edgeVol({ ...q, our_bid: null }, "bid")).toBeNull();
    expect(edgeVol({ ...q, vega_coin: 0 }, "ask")).toBeNull();
  });

  it("compares the size of a value with its limit, and 0 means no limit", () => {
    expect(limitUse(-750, 1500)).toBe(0.5);
    expect(limitUse(100, 0)).toBeNull();
    expect(limitLevel(0.5)).toBe("ok");
    expect(limitLevel(0.8)).toBe("near");
    expect(limitLevel(1.2)).toBe("over");
    expect(limitLevel(null)).toBe("ok");
  });
});

describe("live tuning", () => {
  const { params, limits } = status;

  it("shows vol parameters in vol points and sends them as decimals", () => {
    const ch = paramChanges(params, limits, { half_spread_vol: "2.00" });
    expect(ch).toEqual([{ key: "half_spread_vol", from: params.half_spread_vol, to: 0.02, error: undefined }]);
    expect(setCommand(ch)).toEqual({ cmd: "set", params: { half_spread_vol: 0.02 } });
  });

  it("ignores fields left as they are, or blank", () => {
    expect(paramChanges(params, limits, { half_spread_vol: (params.half_spread_vol * 100).toFixed(2), size: "" })).toEqual([]);
    expect(setCommand([])).toBeNull();
  });

  it("explains values od_mm would refuse, and sends nothing then", () => {
    const ch = paramChanges(params, limits, { size: String(limits.max_order_qty + 1), requote_ms: "250.5", half_spread_vol: "x" });
    expect(ch.map((c) => [c.key, c.error])).toEqual([
      ["half_spread_vol", "not a number"],
      ["size", `0.1 to ${limits.max_order_qty.toFixed(1)} contracts`],
      ["requote_ms", "whole number"],
    ]);
    expect(setCommand(ch)).toBeNull();
  });

  it("includes the allocator switch", () => {
    const ch = paramChanges(params, limits, { allocate_requests: !params.allocate_requests });
    expect(setCommand(ch)).toEqual({ cmd: "set", params: { allocate_requests: !params.allocate_requests } });
  });
});

describe("labels", () => {
  it("sorts rejects and marks the exchange's", () => {
    expect(sortedRejects({ rate_limit: 5, "exch:post_only_reject": 9, vega: 1 })).toEqual([
      { reason: "post_only_reject", n: 9, exchange: true },
      { reason: "rate_limit", n: 5, exchange: false },
      { reason: "vega", n: 1, exchange: false },
    ]);
  });

  it("writes expiries the way Deribit does", () => {
    expect(expiryLabel(1792396800000)).toBe("19OCT26");
    expect(expiryLabel(Date.UTC(2026, 11, 4, 8))).toBe("4DEC26");
  });
});
