// The Research page's data: one JSON file written by tools/research_export.py
// (flow-prior scores) with od_replay --json outputs inside (backtests).
// Scores are bits per trade against a flat rate taken from the test session itself:
// positive means the forecast knew where trades would land better than "every
// option is equally likely" (see tools/prior_eval.py).

import { DASH } from "./format";

export const RESEARCH_FORMAT = 1;

export interface ScoreRow {
  journal: string;
  minutes?: number;
  trades: number;
  bits: number[] | null; // null: a session without trades, not scored
}

export interface ScoreTable {
  rows: ScoreRow[];
  total: { trades: number; bits: number[] };
}

export interface ResearchSession {
  journal: string;
  start_ms: number | null;
  minutes: number;
  trades: number;
  option_minutes: number;
  trades_by_days: number[];
}

export interface ReplayRun {
  config: string;
  events: number;
  sim_s: number;
  trades_quoted: number;
  trades_at_quote: number;
  fills: number;
  volume: number;
  pnl_coin: number;
  fees_coin: number;
  edge_at_fill_vol: number;
  markout_5s_vol: number;
  quotes_up: number;
  off_target_vol: number;
  too_generous: number;
  deferred: number;
  requests: number;
  short_dated_share: number;
}

export interface Replay {
  journal: string;
  runs: ReplayRun[];
}

export interface Research {
  format: number;
  currency: string;
  days_edges: (number | null)[]; // lower edges; the last is null (open-ended)
  moneyness_edges: (number | null)[];
  sessions: ResearchSession[];
  prior: {
    shrink_option_minutes: number;
    rate_per_min: number[][]; // [days bucket][moneyness bucket], trades per minute per option
    option_minutes: number[][];
    trades_by_bucket: number[][];
  };
  walk_forward: {
    shrinks: number[];
    level: ScoreTable & { names: string[] };
    shape: ScoreTable & { names: string[] };
  };
  strength: {
    shrink_option_minutes: number;
    strengths: (number | null)[]; // null: the prior only
    level: ScoreTable;
    shape: ScoreTable;
  };
  replays: Replay[];
}

export async function loadResearch(url: string): Promise<Research> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const r = (await res.json()) as Research;
  if (r.format !== RESEARCH_FORMAT) throw new Error(`${url}: format ${r.format}, expected ${RESEARCH_FORMAT}`);
  return r;
}

/** Bucket labels from lower edges: [0, 1, 2, null] → ["0–1", "1–2", "2+"], scaled and suffixed. */
export function bucketLabels(edges: (number | null)[], scale = 1, unit = ""): string[] {
  const out: string[] = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const lo = (edges[i] ?? 0) * scale;
    const hi = edges[i + 1];
    out.push(hi === null || hi === undefined ? `${+lo.toFixed(4)}${unit}+` : `${+lo.toFixed(4)}–${+(hi * scale).toFixed(4)}${unit}`);
  }
  return out;
}

export const daysLabels = (r: Research) => bucketLabels(r.days_edges, 1, "d");
export const moneynessLabels = (r: Research) => bucketLabels(r.moneyness_edges, 100, "%");

/** "Oct 18 03:50" in UTC, from the session's first exchange time. */
export function sessionLabel(s: ResearchSession): string {
  if (!s.start_ms) return s.journal;
  const d = new Date(s.start_ms);
  const mon = d.toLocaleString("en-US", { month: "short", timeZone: "UTC" });
  return `${mon} ${d.getUTCDate()} ${d.toISOString().slice(11, 16)}`;
}

/**
 * Each session's trades by days-to-expiry bucket, as shares of the trades that were
 * bucketed (a trade before the option's first ticker has no forward and isn't).
 */
export function daysShares(s: ResearchSession): number[] {
  const n = bucketed(s);
  return s.trades_by_days.map((k) => (n > 0 ? k / n : 0));
}

export const bucketed = (s: ResearchSession) => s.trades_by_days.reduce((a, k) => a + k, 0);

/** Bits per trade, signed, 2 decimals, with a real minus sign. */
export function bits(x: number | null | undefined): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return DASH;
  const s = Math.abs(x).toFixed(2);
  if (Number(s) === 0) return "0.00";
  return (x > 0 ? "+" : "−") + s;
}

/** Index of the largest value, or -1. */
export function argmax(xs: (number | undefined)[]): number {
  let best = -1;
  let max = -Infinity;
  xs.forEach((x, i) => {
    if (x !== undefined && Number.isFinite(x) && x > max) [best, max] = [i, x];
  });
  return best;
}

/**
 * A walk-forward column for a prior kind and shrink, or -1. Columns are named
 * "pooled/1000", or plain "pooled" when only an unshrunk prior was scored.
 */
export function wfColumn(names: string[], kind: "last" | "pooled", shrink: number): number {
  const i = names.indexOf(`${kind}/${shrink}`);
  return i >= 0 || shrink !== 0 ? i : names.indexOf(kind);
}

export function strengthLabel(m: number | null): string {
  return m === null ? "prior only" : m === 0 ? "0 (now only)" : String(m);
}

/** Config file name without .json, as the backtest's row label. */
export function configLabel(file: string): string {
  return file.replace(/\.json$/, "");
}
