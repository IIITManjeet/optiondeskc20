import { num, price, usd } from "../../lib/format";
import { Empty, Panel } from "../../panels/Panel";
import type { MmPosition } from "../mmTypes";

export function MmPositions({ positions, currency, dim }: { positions: MmPosition[]; currency: string; dim: boolean }) {
  const rows = [...positions].sort((a, b) => Math.abs(b.vega_usd) - Math.abs(a.vega_usd));
  return (
    <Panel title="Positions" right={<span className="muted">largest vega first</span>} dim={dim} className="mm-positions">
      {rows.length === 0 ? (
        <Empty>Flat</Empty>
      ) : (
        <div className="scroll">
          <table className="grid">
            <thead>
              <tr>
                <th>instrument</th>
                <th className="r">qty</th>
                <th className="r">mark</th>
                <th className="r">P&L ({currency})</th>
                <th className="r">delta</th>
                <th className="r">vega $</th>
                <th className="r">theta $</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.instrument} className={p.priced ? undefined : "unpriced"} title={p.priced ? undefined : "not in the market view: no value"}>
                  <td>{p.instrument}</td>
                  <td className={`num ${p.qty > 0 ? "bid" : "ask"}`}>{num(p.qty, p.instrument.endsWith("PERPETUAL") ? 0 : 1)}</td>
                  <td className="num">{p.instrument.endsWith("PERPETUAL") ? usd(p.mark_coin, 1) : price(p.mark_coin)}</td>
                  <td className={`num ${p.pnl_coin > 0 ? "bid" : p.pnl_coin < 0 ? "ask" : ""}`}>{num(p.pnl_coin, 5)}</td>
                  <td className="num">{num(p.delta, 3)}</td>
                  <td className="num">{usd(p.vega_usd, 0)}</td>
                  <td className="num">{usd(p.theta_usd, 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
