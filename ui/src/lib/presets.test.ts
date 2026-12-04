import { describe, expect, it } from "vitest";
import { FIELDS, applyEdits, getAt, shownDefault, shownValue, unknownKeys, validPresetName, type Config } from "./presets";

// The shape of examples/mm_btc.json.
const base: Config = {
  expiries: [],
  min_days: 0.5,
  max_days: 14,
  flow_prior: "../data/flow/btc_pooled_2026-10-18.json",
  quote: { half_spread_vol: 0.015, size: 0.5 },
  limits: { max_order_qty: 1.0, max_abs_vega_usd: 3000 },
  hedge: { threshold_coin: 0.25, hedge_collateral: false },
};
const field = (key: string) => FIELDS.find((f) => f.path.join(".") === key)!;

describe("showing a preset", () => {
  it("shows vol in vol points and left-out fields as empty, with the engine's default", () => {
    const hs = field("quote.half_spread_vol");
    expect(shownValue(hs, getAt(base, hs.path))).toBe("1.50");
    const tick = field("quote.max_tick_vol");
    expect(shownValue(tick, getAt(base, tick.path))).toBe("");
    expect(shownDefault(tick)).toBe("5.0");
    expect(shownDefault(field("flow_prior"))).toBe("none");
  });

  it("lists fields it doesn't know, so nothing is hidden", () => {
    expect(unknownKeys({ ...base, quote: { ...(base.quote as Config), mystery: 1 }, extra: true })).toEqual([
      "quote.mystery",
      "extra",
    ]);
    expect(unknownKeys(base)).toEqual([]);
  });
});

describe("editing a copy", () => {
  it("writes edits back in file units, into the right section", () => {
    const { config, changes } = applyEdits(base, { "quote.half_spread_vol": "3.00", "limits.price_band_vol": "5", requote_ms: "500" });
    expect(changes.map((c) => [c.key, c.from, c.to, c.error])).toEqual([
      ["quote.half_spread_vol", "1.50", "3.00", undefined],
      ["requote_ms", "", "500", undefined],
      ["limits.price_band_vol", "", "5", undefined],
    ]);
    expect(getAt(config, ["quote", "half_spread_vol"])).toBeCloseTo(0.03);
    expect(getAt(config, ["limits", "price_band_vol"])).toBeCloseTo(0.05);
    expect(config.requote_ms).toBe(500);
    expect(getAt(config, ["quote", "size"])).toBe(0.5); // untouched siblings stay
    expect(getAt(base, ["quote", "half_spread_vol"])).toBe(0.015); // the base is not modified
  });

  it("ignores fields typed back to what they were", () => {
    expect(applyEdits(base, { "quote.half_spread_vol": "1.5", max_days: " 14 ", min_days: "0.50" }).changes).toEqual([]);
    expect(applyEdits(base, { "quote.half_spread_vol": "1.5", max_days: "7" }).changes.map((c) => c.key)).toEqual(["max_days"]);
  });

  it("removes a cleared field so the default applies again", () => {
    const { config } = applyEdits(base, { "hedge.threshold_coin": "", flow_prior: "" });
    expect(getAt(config, ["hedge", "threshold_coin"])).toBeUndefined();
    expect(getAt(config, ["hedge", "hedge_collateral"])).toBe(false);
    expect("flow_prior" in config).toBe(false);
  });

  it("explains values that can't be saved, and leaves them out", () => {
    const { config, changes } = applyEdits(base, {
      "quote.size": "lots",
      requote_ms: "250.5",
      max_days: "-1",
      expiries: "27nov26, soon",
      otm_only: "maybe",
    });
    expect(changes.map((c) => [c.key, c.error])).toEqual([
      ["expiries", "expiry labels like 27NOV26"],
      ["max_days", "can't be negative"],
      ["otm_only", "true or false"],
      ["quote.size", "not a number"],
      ["requote_ms", "whole number"],
    ]);
    expect(config).toEqual(base);
  });

  it("reads expiries as labels", () => {
    expect(applyEdits(base, { expiries: "27nov26 25DEC26" }).config.expiries).toEqual(["27NOV26", "25DEC26"]);
  });

  it("accepts the same preset names od_web does", () => {
    expect(validPresetName("wide_2")).toBe(true);
    expect(validPresetName("../x")).toBe(false);
    expect(validPresetName("")).toBe(false);
    expect(validPresetName("a".repeat(41))).toBe(false);
  });
});
