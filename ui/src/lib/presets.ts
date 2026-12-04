// The market maker's config file (a preset), for the Configs page: which fields it
// has, how they are shown, and editing a copy. The format is load_mm_config() in
// src/mm_engine.cpp; the defaults below mirror MmConfig and its parts (QuoteParams,
// RiskLimits, HedgeParams) and apply when a file leaves a field out.

export type Config = Record<string, unknown>;

export interface Field {
  path: string[]; // into the JSON, e.g. ["quote", "size"]
  label: string;
  group: "Which options" | "Quoting" | "Risk gate" | "Hedging" | "Request budget" | "Account";
  kind: "number" | "int" | "bool" | "list" | "text";
  unit?: string;
  scale?: number; // shown = file value x scale (vol in vol points)
  digits?: number;
  def: number | boolean | string[] | string | null;
  help?: string;
}

export const FIELDS: Field[] = [
  { path: ["expiries"], label: "expiries", group: "Which options", kind: "list", def: [], help: "labels like 27NOV26; empty = every expiry in the window below" },
  { path: ["min_days"], label: "min days", group: "Which options", kind: "number", unit: "days", digits: 2, def: 0.5 },
  { path: ["max_days"], label: "max days", group: "Which options", kind: "number", unit: "days", digits: 1, def: 10 },
  { path: ["max_moneyness"], label: "max |ln K/F|", group: "Which options", kind: "number", digits: 3, def: 0.08 },
  { path: ["otm_only"], label: "OTM only", group: "Which options", kind: "bool", def: true },

  { path: ["quote", "half_spread_vol"], label: "half spread", group: "Quoting", kind: "number", unit: "vol pts", scale: 100, digits: 2, def: 0.015 },
  { path: ["quote", "skew_vol_per_1k_vega"], label: "skew per $1k vega", group: "Quoting", kind: "number", unit: "vol pts", scale: 100, digits: 2, def: 0.005 },
  { path: ["quote", "max_skew_vol"], label: "max skew", group: "Quoting", kind: "number", unit: "vol pts", scale: 100, digits: 2, def: 0.05 },
  { path: ["quote", "size"], label: "size", group: "Quoting", kind: "number", unit: "contracts", digits: 1, def: 0.5 },
  { path: ["quote", "max_position"], label: "max position", group: "Quoting", kind: "number", unit: "contracts", digits: 1, def: 3 },
  { path: ["quote", "max_tick_vol"], label: "max tick", group: "Quoting", kind: "number", unit: "vol pts", scale: 100, digits: 1, def: 0.05 },
  { path: ["quote", "min_edge_to_fee"], label: "min edge / fee", group: "Quoting", kind: "number", unit: "x", digits: 2, def: 1 },
  { path: ["requote_ms"], label: "requote every", group: "Quoting", kind: "int", unit: "ms", def: 250 },
  { path: ["min_requote_ticks"], label: "min move", group: "Quoting", kind: "number", unit: "ticks", digits: 1, def: 1 },

  { path: ["limits", "max_order_qty"], label: "max order", group: "Risk gate", kind: "number", unit: "contracts", digits: 1, def: 1 },
  { path: ["limits", "max_position"], label: "max position", group: "Risk gate", kind: "number", unit: "contracts", digits: 1, def: 3 },
  { path: ["limits", "max_abs_vega_usd"], label: "max |vega|", group: "Risk gate", kind: "number", unit: "$/vol pt", digits: 0, def: 3000 },
  { path: ["limits", "max_abs_vega_per_expiry_usd"], label: "max |vega| per expiry", group: "Risk gate", kind: "number", unit: "$/vol pt", digits: 0, def: 1500, help: "0 = no limit" },
  { path: ["limits", "price_band_vol"], label: "fat-finger band", group: "Risk gate", kind: "number", unit: "vol pts", scale: 100, digits: 1, def: 0.1 },
  { path: ["limits", "max_orders_per_sec"], label: "orders per second", group: "Risk gate", kind: "number", unit: "/s", digits: 1, def: 20 },
  { path: ["limits", "burst"], label: "burst", group: "Risk gate", kind: "number", unit: "orders", digits: 0, def: 40 },

  { path: ["hedge", "threshold_coin"], label: "hedge threshold", group: "Hedging", kind: "number", unit: "coin", digits: 2, def: 0.25 },
  { path: ["hedge", "hedge_collateral"], label: "hedge collateral", group: "Hedging", kind: "bool", def: false, help: "also hedge the coin balance's own delta" },

  { path: ["allocate_requests"], label: "allocator", group: "Request budget", kind: "bool", def: true, help: "spend the rate limit on the most valuable updates first" },
  { path: ["flow_prior"], label: "flow prior", group: "Request budget", kind: "text", def: null, help: "file from journal_stats.py --profile; empty = none" },
  { path: ["prior_strength_min"], label: "prior weight", group: "Request budget", kind: "number", unit: "min", digits: 0, def: 10 },
  { path: ["fill_rate_floor_per_min"], label: "fill-rate floor", group: "Request budget", kind: "number", unit: "/min", digits: 3, def: 0.005 },

  { path: ["coin_balance"], label: "coin balance", group: "Account", kind: "number", unit: "coin", digits: 2, def: 2 },
];

export const GROUPS = [...new Set(FIELDS.map((f) => f.group))];

export const fieldKey = (f: Field) => f.path.join(".");

export function getAt(cfg: Config, path: string[]): unknown {
  let x: unknown = cfg;
  for (const k of path) {
    if (x === null || typeof x !== "object") return undefined;
    x = (x as Record<string, unknown>)[k];
  }
  return x;
}

function setAt(cfg: Config, path: string[], value: unknown): Config {
  const [k, ...rest] = path as [string, ...string[]];
  const inner = cfg[k];
  return {
    ...cfg,
    [k]: rest.length === 0 ? value : setAt(inner !== null && typeof inner === "object" ? (inner as Config) : {}, rest, value),
  };
}

/** A field's value in the file as shown in the form: "" when the file leaves it out. */
export function shownValue(f: Field, v: unknown): string {
  if (v === undefined || v === null) return "";
  if (f.kind === "list") return Array.isArray(v) ? v.join(", ") : String(v);
  if (f.kind === "bool") return v ? "true" : "false";
  if (f.kind === "text") return String(v);
  return typeof v === "number" ? (v * (f.scale ?? 1)).toFixed(f.digits ?? 0) : String(v);
}

/** The default, as the form shows it (for the placeholder). */
export function shownDefault(f: Field): string {
  return f.def === null ? "none" : shownValue(f, f.def);
}

export type Edits = Record<string, string>; // fieldKey -> what the user typed

export interface Change {
  key: string;
  label: string;
  from: string; // as shown; "" = left out (default)
  to: string;
  error?: string;
}

/**
 * The base config with the edits applied (in file units), each change listed with
 * a reason if it can't be saved. A field cleared to "" is removed from the file, so
 * the engine's default applies again.
 */
export function applyEdits(base: Config, edits: Edits): { config: Config; changes: Change[] } {
  let config = structuredClone(base);
  const changes: Change[] = [];
  for (const f of FIELDS) {
    const text = edits[fieldKey(f)];
    if (text === undefined) continue;
    const old = getAt(base, f.path);
    const from = shownValue(f, old);
    const to = text.trim();
    if (to === from) continue;
    // "14" and "14.0" are the same number: not a change.
    if ((f.kind === "number" || f.kind === "int") && typeof old === "number" && to !== "" &&
        Math.abs(Number(to) / (f.scale ?? 1) - old) < 1e-12) continue;
    const change: Change = { key: fieldKey(f), label: f.label, from, to };
    let value: unknown;
    if (to === "") value = undefined;
    else if (f.kind === "bool") {
      if (to !== "true" && to !== "false") change.error = "true or false";
      value = to === "true";
    } else if (f.kind === "list") {
      value = to.split(/[\s,]+/).filter(Boolean).map((s) => s.toUpperCase());
      if ((value as string[]).some((s) => !/^\d{1,2}[A-Z]{3}\d{2}$/.test(s))) change.error = "expiry labels like 27NOV26";
    } else if (f.kind === "text") value = to;
    else {
      const n = Number(to) / (f.scale ?? 1);
      if (!Number.isFinite(n)) change.error = "not a number";
      else if (n < 0) change.error = "can't be negative";
      else if (f.kind === "int" && !Number.isInteger(n)) change.error = "whole number";
      value = n;
    }
    changes.push(change);
    if (!change.error) config = value === undefined ? removeAt(config, f.path) : setAt(config, f.path, value);
  }
  return { config, changes };
}

function removeAt(cfg: Config, path: string[]): Config {
  const [k, ...rest] = path as [string, ...string[]];
  if (rest.length === 0) {
    const { [k]: _, ...others } = cfg;
    return others;
  }
  const inner = cfg[k];
  return inner !== null && typeof inner === "object" ? { ...cfg, [k]: removeAt(inner as Config, rest) } : cfg;
}

/** Fields the file has that this page doesn't know (kept as they are when saving). */
export function unknownKeys(cfg: Config): string[] {
  const known = new Set(FIELDS.map(fieldKey));
  const out: string[] = [];
  const walk = (x: Config, prefix: string[]) => {
    for (const [k, v] of Object.entries(x)) {
      const p = [...prefix, k];
      if (known.has(p.join("."))) continue;
      if (v !== null && typeof v === "object" && !Array.isArray(v) && FIELDS.some((f) => f.path[0] === k)) walk(v as Config, p);
      else out.push(p.join("."));
    }
  };
  walk(cfg, []);
  return out;
}

export const validPresetName = (s: string) => /^[A-Za-z0-9_-]{1,40}$/.test(s);
