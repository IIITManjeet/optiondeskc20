// Mirror of od::MarketMaker::status_json() in src/mm_engine.cpp, plus the fields
// od_mm adds (mode, config, pid, started_ms). Change both together (docs/UI.md).
// Units: IVs decimal; prices in the coin; vega USD per vol point; edge and
// mark-outs in vol points; delta in coin; times epoch ms UTC. null = no value.

export type Side = "buy" | "sell";

export interface MmQuote {
  instrument: string;
  type: "C" | "P";
  strike: number;
  expiry_ms: number;
  bid: number | null; // market
  ask: number | null;
  our_bid: number | null; // our resting orders
  our_ask: number | null;
  theo: number;
  theo_iv: number;
  vega_coin: number; // coin per vol point, per contract
  position: number;
  trades_per_min: number; // expected, flow prior blended with what traded
}

export interface MmPosition {
  instrument: string;
  qty: number;
  priced: boolean;
  expiry_ms: number;
  mark_coin: number;
  pnl_coin: number;
  delta: number;
  vega_usd: number;
  theta_usd: number;
}

export interface MmFill {
  exch_ms: number;
  instrument: string;
  side: Side;
  qty: number;
  price: number;
  theo: number;
  edge_vol: number;
  mark_vol: (number | null)[]; // one per mark_horizons_s; null until it settles
}

export interface MmParams {
  half_spread_vol: number;
  skew_vol_per_1k_vega: number;
  max_skew_vol: number;
  size: number;
  max_position: number;
  max_tick_vol: number;
  min_edge_to_fee: number;
  requote_ms: number;
  min_requote_ticks: number;
  allocate_requests: boolean;
  prior_strength_min: number;
  fill_rate_floor_per_min: number;
  hedge_threshold_coin: number;
}

export interface MmLimits {
  max_order_qty: number;
  max_position: number;
  max_abs_vega_usd: number;
  max_abs_vega_per_expiry_usd: number; // 0 = no limit
  price_band_vol: number;
  max_orders_per_sec: number;
  hedge_threshold_coin: number;
}

export interface MmStatus {
  type: "mm_status";
  mode: "sim" | "testnet";
  config: string;
  pid: number;
  started_ms: number;
  currency: string;
  exch_ms: number;
  ready: boolean;
  killed: boolean;
  index: number | null;
  pnl: { coin: number; usd: number | null; fees_coin: number };
  orders: { live: number; fills: number; volume: number; hedges: number };
  greeks: {
    delta_coin: number;
    delta_usd_view: number;
    gamma_1pct_coin: number;
    vega_usd: number;
    theta_usd: number;
    vega_by_expiry: { expiry_ms: number; vega_usd: number }[];
  };
  limits: MmLimits;
  params: MmParams;
  positions: MmPosition[];
  quotes: MmQuote[];
  fills: MmFill[];
  mark_horizons_s: number[];
  quality: {
    trades_quoted: number;
    trades_at_quote: number;
    quotes_up: number; // shares as fractions
    off_target_vol: number;
    too_generous: number;
    deferred: number;
    requests: number;
    short_dated_share: number;
    edge_at_fill_vol: number | null;
    markouts: { horizon_s: number; vol: number | null; coin: number }[];
  };
  rejects: Record<string, number>;
}

/** From od_web: whether od_mm is reachable, and whether this page may command it. */
export interface MmLink {
  type: "mm_link";
  up: boolean;
  commands: boolean;
  socket: string;
}

/** od_mm's answer to a POST /api/mm (or od_web's own refusal). */
export interface MmReply {
  ok: boolean;
  error?: string;
  killed?: boolean;
  params?: MmParams;
}

/** GET /api/presets: a config od_web can start od_mm with. */
export interface PresetInfo {
  id: string; // "builtin:mm_btc" | "user:<name>"
  name: string;
  builtin: boolean;
  path: string;
  ok: boolean; // the engine's config loader accepts it
  error?: string;
  config: Record<string, unknown> | null;
}

/** GET /api/mm/process: the last od_mm started from od_web. */
export interface ProcessState {
  running: boolean;
  pid: number | null;
  label?: string; // the preset id
  started_ms?: number;
  exit_code?: number;
  exit_signal?: number;
  log?: string;
  log_tail?: string;
}
