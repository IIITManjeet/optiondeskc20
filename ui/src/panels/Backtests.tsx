import { count, num, volPts } from "../lib/format";
import { configLabel, type Replay } from "../lib/research";
import { Empty, Panel } from "./Panel";

const pct = (x: number) => (100 * x).toFixed(1) + "%";

/** od_replay comparisons: the same journal through several configs, side by side. */
export function Backtests({ replays }: { replays: Replay[] }) {
  return (
    <Panel title="Backtests" className="r-bt" right={<span className="muted">od_replay, simulated fills</span>}>
      {replays.length === 0 && <Empty>No replays exported</Empty>}
      {replays.map((rp) => (
        <div key={rp.journal} className="bt">
          <div className="bt-head muted">
            {rp.journal} · {num((rp.runs[0]?.sim_s ?? 0) / 60, 0)} min
          </div>
          <table className="grid">
            <thead>
              <tr>
                <th>config</th>
                <th className="r">quotes up</th>
                <th className="r" title="average distance of the resting price from the wanted one">
                  off target
                </th>
                <th className="r" title="share of resting time on the generous side of the wanted price">
                  too generous
                </th>
                <th className="r">requests</th>
                <th className="r" title="share of requests spent on options under 2 days">
                  to &lt;2-day
                </th>
                <th className="r" title="public trades in quoted options / at one of our prices">
                  trades / at px
                </th>
                <th className="r">fills</th>
                <th className="r">P&amp;L (coin)</th>
                <th className="r" title="model edge at fill, vol points">
                  edge@fill
                </th>
                <th className="r" title="mark-out 5 s after the fill, vol points">
                  mark-out 5s
                </th>
              </tr>
            </thead>
            <tbody>
              {rp.runs.map((x) => (
                <tr key={x.config}>
                  <td className="accent">{configLabel(x.config)}</td>
                  <td className="num r">{pct(x.quotes_up)}</td>
                  <td className="num r">{num(x.off_target_vol, 2)}</td>
                  <td className="num r">{pct(x.too_generous)}</td>
                  <td className="num r">{count(x.requests)}</td>
                  <td className="num r">{pct(x.short_dated_share)}</td>
                  <td className="num r">
                    {x.trades_quoted} / {x.trades_at_quote}
                  </td>
                  <td className="num r">{x.fills}</td>
                  <td className="num r">{x.fills ? num(x.pnl_coin, 5) : "–"}</td>
                  <td className="num r">{x.fills ? volPts(x.edge_at_fill_vol / 100) : "–"}</td>
                  <td className="num r">{x.fills ? volPts(x.markout_5s_vol / 100) : "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </Panel>
  );
}
