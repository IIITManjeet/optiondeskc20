// Display helpers for the market maker page (console build only). Everything
// financial comes from od_mm; these only rescale and compare what it sent.

import type { MmLimits, MmParams, MmQuote } from "../console/mmTypes";

/**
 * Our edge over theo on one side, in vol points (positive = we'd buy below / sell
 * above theo). null when that side has no order or the option has no vega.
 */
export function edgeVol(q: MmQuote, side: "bid" | "ask"): number | null {
  const px = side === "bid" ? q.our_bid : q.our_ask;
  if (px === null || !(q.vega_coin > 0)) return null;
  return (side === "bid" ? q.theo - px : px - q.theo) / q.vega_coin;
}

/** |value| as a share of a limit; null when there is no limit (0 or less). */
export function limitUse(value: number, limit: number): number | null {
  return limit > 0 ? Math.abs(value) / limit : null;
}

/** How close to a limit: "ok" under 70%, "near" under 100%, then "over". */
export function limitLevel(share: number | null): "ok" | "near" | "over" {
  if (share === null || share < 0.7) return "ok";
  return share < 1 ? "near" : "over";
}

type NumKey = Exclude<keyof MmParams, "allocate_requests">;

export interface ParamSpec {
  key: NumKey;
  label: string;
  unit: string;
  scale: number; // shown = wire x scale
  digits: number;
  min: number; // wire units, as od_mm checks them
  max: number | ((l: MmLimits) => number);
  integer?: boolean;
  help: string;
}

// Mirrors the ranges in MarketMaker::apply_command(); od_mm has the last word.
export const PARAMS: ParamSpec[] = [
  { key: "half_spread_vol", label: "half spread", unit: "vol pts", scale: 100, digits: 2, min: 0.001, max: 0.5, help: "each side of theo" },
  { key: "skew_vol_per_1k_vega", label: "skew per $1k vega", unit: "vol pts", scale: 100, digits: 2, min: 0, max: 0.1, help: "inventory skew by portfolio vega" },
  { key: "max_skew_vol", label: "max skew", unit: "vol pts", scale: 100, digits: 2, min: 0, max: 0.5, help: "cap on the inventory skew" },
  { key: "size", label: "size", unit: "contracts", scale: 1, digits: 1, min: 0.1, max: (l) => l.max_order_qty, help: "per side; at most the gate's max order" },
  { key: "max_position", label: "max position", unit: "contracts", scale: 1, digits: 1, min: 0, max: (l) => l.max_position, help: "per option; at most the gate's limit" },
  { key: "max_tick_vol", label: "max tick", unit: "vol pts", scale: 100, digits: 1, min: 0.001, max: 1, help: "drop a side when a tick is worth more" },
  { key: "min_edge_to_fee", label: "min edge / fee", unit: "x", scale: 1, digits: 2, min: 0, max: 100, help: "edge must cover the fee this many times" },
  { key: "requote_ms", label: "requote every", unit: "ms", scale: 1, digits: 0, min: 50, max: 60000, integer: true, help: "how often quotes are revised" },
  { key: "min_requote_ticks", label: "min move", unit: "ticks", scale: 1, digits: 1, min: 0, max: 100, help: "don't amend for less" },
  { key: "prior_strength_min", label: "prior weight", unit: "min", scale: 1, digits: 0, min: 0, max: 1e5, help: "flow prior, in minutes of observation" },
  { key: "fill_rate_floor_per_min", label: "fill-rate floor", unit: "/min", scale: 1, digits: 3, min: 0, max: 10, help: "so untraded options get some budget" },
  { key: "hedge_threshold_coin", label: "hedge threshold", unit: "coin", scale: 1, digits: 2, min: 0.01, max: 10, help: "delta-hedge beyond this" },
];

export function maxOf(spec: ParamSpec, limits: MmLimits): number {
  return typeof spec.max === "function" ? spec.max(limits) : spec.max;
}

/** Wire value as shown in the form. */
export function shown(spec: ParamSpec, wire: number): string {
  return (wire * spec.scale).toFixed(spec.digits);
}

/** Edits are display strings, keyed like MmParams; allocate_requests is a boolean. */
export type ParamEdits = Partial<Record<NumKey, string>> & { allocate_requests?: boolean };

export interface ParamChange {
  key: keyof MmParams;
  from: number | boolean;
  to: number | boolean;
  error?: string;
}

/**
 * The edits that differ from the current parameters, in wire units, each checked
 * against the range od_mm will apply (so the page can explain before sending).
 */
export function paramChanges(current: MmParams, limits: MmLimits, edits: ParamEdits): ParamChange[] {
  const out: ParamChange[] = [];
  for (const spec of PARAMS) {
    const text = edits[spec.key];
    if (text === undefined || text.trim() === "" || text === shown(spec, current[spec.key])) continue;
    const to = Number(text) / spec.scale;
    const from = current[spec.key];
    const hi = maxOf(spec, limits);
    let error: string | undefined;
    if (!Number.isFinite(to)) error = "not a number";
    else if (spec.integer && !Number.isInteger(to)) error = "whole number";
    else if (to < spec.min || to > hi) error = `${shown(spec, spec.min)} to ${shown(spec, hi)} ${spec.unit}`;
    if (!error && Math.abs(to - from) < 1e-12) continue;
    out.push({ key: spec.key, from, to, error });
  }
  if (edits.allocate_requests !== undefined && edits.allocate_requests !== current.allocate_requests)
    out.push({ key: "allocate_requests", from: current.allocate_requests, to: edits.allocate_requests });
  return out;
}

/** The body of a set command, or null if any change is invalid or there are none. */
export function setCommand(changes: ParamChange[]): { cmd: "set"; params: Partial<MmParams> } | null {
  if (changes.length === 0 || changes.some((c) => c.error)) return null;
  const params: Record<string, number | boolean> = {};
  for (const c of changes) params[c.key] = c.to;
  return { cmd: "set", params: params as Partial<MmParams> };
}

/** Rejects, most frequent first. "exch:" ones came from the exchange, the rest from our gate. */
export function sortedRejects(rejects: Record<string, number>): { reason: string; n: number; exchange: boolean }[] {
  return Object.entries(rejects)
    .map(([reason, n]) => ({ reason: reason.replace(/^exch:/, ""), n, exchange: reason.startsWith("exch:") }))
    .sort((a, b) => b.n - a.n);
}

/** Expiry label from epoch ms, as Deribit writes it: 1792396800000 -> "19OCT26". */
export function expiryLabel(ms: number): string {
  const d = new Date(ms);
  const mon = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"][d.getUTCMonth()];
  return `${d.getUTCDate()}${mon}${String(d.getUTCFullYear()).slice(2)}`;
}
