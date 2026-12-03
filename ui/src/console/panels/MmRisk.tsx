import { expiryLabel, limitLevel, limitUse } from "../../lib/mm";
import { num, usd } from "../../lib/format";
import { Panel } from "../../panels/Panel";
import type { MmStatus } from "../mmTypes";

/** Greeks against the limits the risk gate enforces. */
export function MmRisk({ status, dim }: { status: MmStatus; dim: boolean }) {
  const { greeks: g, limits: l } = status;
  return (
    <Panel title="Risk" right={<span className="muted">against the gate's limits</span>} dim={dim} className="mm-risk">
      <table className="grid limits">
        <tbody>
          <LimitRow label="vega" value={g.vega_usd} limit={l.max_abs_vega_usd} fmt={(v) => `$${usd(v, 0)}`} />
          {g.vega_by_expiry.map((e) => (
            <LimitRow
              key={e.expiry_ms}
              label={`  ${expiryLabel(e.expiry_ms)}`}
              value={e.vega_usd}
              limit={l.max_abs_vega_per_expiry_usd}
              fmt={(v) => `$${usd(v, 0)}`}
            />
          ))}
          <LimitRow
            label="delta (hedged)"
            value={g.delta_coin}
            limit={l.hedge_threshold_coin}
            fmt={(v) => `${num(v, 3)} ${status.currency}`}
            note="hedge threshold"
          />
        </tbody>
      </table>
      <dl className="stats">
        <div>
          <dt>gamma, per 1% move</dt>
          <dd className="num">{num(g.gamma_1pct_coin, 3)} {status.currency}</dd>
        </div>
        <div>
          <dt>theta, per day</dt>
          <dd className="num">${usd(g.theta_usd, 0)}</dd>
        </div>
        <div>
          <dt>max order / position</dt>
          <dd className="num">
            {num(l.max_order_qty, 1)} / {num(l.max_position, 1)}
          </dd>
        </div>
        <div>
          <dt>fat-finger band</dt>
          <dd className="num">±{num(100 * l.price_band_vol, 1)} vol pts</dd>
        </div>
      </dl>
    </Panel>
  );
}

function LimitRow({
  label,
  value,
  limit,
  fmt,
  note,
}: {
  label: string;
  value: number;
  limit: number;
  fmt: (v: number) => string;
  note?: string;
}) {
  const share = limitUse(value, limit);
  const level = limitLevel(share);
  return (
    <tr className={`lvl-${level}`} title={note}>
      <td className="pre">{label}</td>
      <td className="num">{fmt(value)}</td>
      <td className="bar-cell">
        <div className="limitbar">
          <div style={{ width: `${Math.min(100, 100 * (share ?? 0))}%` }} />
        </div>
      </td>
      <td className="num muted">{share === null ? "no limit" : `${Math.round(100 * share)}% of ${fmt(limit).replace("-", "")}`}</td>
    </tr>
  );
}
