import { num, price, utcTime } from "../../lib/format";
import { Empty, Panel } from "../../panels/Panel";
import type { MmFill } from "../mmTypes";

/** Our option fills, newest first: model edge at the fill, then what the market did. */
export function MmFills({ fills, horizons, dim }: { fills: MmFill[]; horizons: number[]; dim: boolean }) {
  const rows = [...fills].reverse();
  return (
    <Panel
      title="Fills"
      right={<span className="muted">edge and mark-outs in vol pts; + is good for us</span>}
      dim={dim}
      className="mm-fills"
    >
      {rows.length === 0 ? (
        <Empty>No fills yet</Empty>
      ) : (
        <div className="scroll">
          <table className="grid">
            <thead>
              <tr>
                <th>time</th>
                <th>instrument</th>
                <th>side</th>
                <th className="r">qty</th>
                <th className="r">price</th>
                <th className="r">theo</th>
                <th className="r">edge</th>
                {horizons.map((h) => (
                  <th key={h} className="r">
                    {h}s
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((f, i) => (
                <tr key={`${f.exch_ms}-${f.instrument}-${i}`}>
                  <td className="num">{utcTime(f.exch_ms)}</td>
                  <td>{f.instrument}</td>
                  <td className={f.side === "buy" ? "bid" : "ask"}>{f.side}</td>
                  <td className="num">{num(f.qty, 1)}</td>
                  <td className="num">{price(f.price)}</td>
                  <td className="num muted">{price(f.theo)}</td>
                  <td className="num">{num(f.edge_vol, 2)}</td>
                  {f.mark_vol.map((m, h) => (
                    <td key={h} className={`num ${m === null ? "muted" : m > 0 ? "bid" : m < 0 ? "ask" : ""}`}>
                      {m === null ? "…" : num(m, 2)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
