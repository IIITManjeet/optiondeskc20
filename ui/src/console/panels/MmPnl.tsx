import { count, num, usd } from "../../lib/format";
import { Panel } from "../../panels/Panel";
import type { PnlPoint } from "../mmStore";
import type { MmStatus } from "../mmTypes";

export function MmPnl({ status, history, dim }: { status: MmStatus; history: PnlPoint[]; dim: boolean }) {
  const { pnl, orders } = status;
  const sign = pnl.coin > 0 ? "bid" : pnl.coin < 0 ? "ask" : "";
  const stats: [string, string][] = [
    ["fees", `${num(pnl.fees_coin, 5)} ${status.currency}`],
    ["fills", count(orders.fills)],
    ["option volume", `${num(orders.volume, 1)} contracts`],
    ["live orders", count(orders.live)],
    ["hedges", count(orders.hedges)],
  ];
  return (
    <Panel title="P&L" right={<span className="muted">since od_mm started, after fees</span>} dim={dim} className="mm-pnl">
      <div className="pnl-big">
        <b className={`num ${sign}`}>{pnl.usd === null ? "–" : `${pnl.usd >= 0 ? "+" : "−"}$${usd(Math.abs(pnl.usd), 0)}`}</b>
        <span className={`num ${sign}`}>
          {pnl.coin >= 0 ? "+" : ""}
          {num(pnl.coin, 5)} {status.currency}
        </span>
      </div>
      <PnlLine history={history} />
      <dl className="stats">
        {stats.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd className="num">{v}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

/** P&L in USD over the session, with the zero line. Inline SVG: one line, no axes needed. */
function PnlLine({ history }: { history: PnlPoint[] }) {
  const pts = history.filter((h) => h.usd !== null) as { t: number; usd: number }[];
  const w = 300;
  const h = 56;
  if (pts.length < 2) return <div className="pnl-line empty">collecting…</div>;
  const lo = Math.min(0, ...pts.map((p) => p.usd));
  const hi = Math.max(0, ...pts.map((p) => p.usd));
  const span = hi - lo || 1;
  const t0 = pts[0]!.t;
  const t1 = pts[pts.length - 1]!.t;
  const x = (t: number) => ((t - t0) / (t1 - t0 || 1)) * w;
  const y = (v: number) => h - 2 - ((v - lo) / span) * (h - 4);
  return (
    <svg className="pnl-line" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
      <line className="zero" x1={0} x2={w} y1={y(0)} y2={y(0)} />
      <polyline points={pts.map((p) => `${x(p.t)},${y(p.usd)}`).join(" ")} />
    </svg>
  );
}
