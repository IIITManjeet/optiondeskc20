import { useMemo } from "react";
import { edgeVol, expiryLabel } from "../../lib/mm";
import { iv, num, price, strike } from "../../lib/format";
import { Empty, Panel } from "../../panels/Panel";
import type { MmQuote } from "../mmTypes";

/** Our quotes next to the market's and theo. "touch": we are at the best price. */
export function MmQuotes({ quotes, dim }: { quotes: MmQuote[]; dim: boolean }) {
  const rows = useMemo(
    () => [...quotes].sort((a, b) => a.expiry_ms - b.expiry_ms || a.strike - b.strike || a.type.localeCompare(b.type)),
    [quotes],
  );
  const showing = quotes.filter((q) => q.our_bid !== null || q.our_ask !== null).length;
  return (
    <Panel
      title="Quotes"
      right={
        <span className="muted">
          {showing} of {quotes.length} options showing a quote · edge in vol pts vs theo
        </span>
      }
      dim={dim}
      className="mm-quotes"
    >
      {rows.length === 0 ? (
        <Empty>Nothing quoted yet</Empty>
      ) : (
        <div className="scroll">
          <table className="grid mm-quote-table">
            <thead>
              <tr>
                <th>option</th>
                <th className="r">pos</th>
                <th className="r">mkt bid</th>
                <th className="r">our bid</th>
                <th className="r">edge</th>
                <th className="r">theo</th>
                <th className="r">edge</th>
                <th className="r">our ask</th>
                <th className="r">mkt ask</th>
                <th className="r">theo IV</th>
                <th className="r" title="expected trades per minute: flow prior blended with what traded">trades/min</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((q) => {
                const eb = edgeVol(q, "bid");
                const ea = edgeVol(q, "ask");
                const bidTouch = q.our_bid !== null && q.bid !== null && q.our_bid >= q.bid;
                const askTouch = q.our_ask !== null && q.ask !== null && q.our_ask <= q.ask;
                return (
                  <tr key={q.instrument}>
                    <td>
                      {expiryLabel(q.expiry_ms)} <b>{strike(q.strike)}</b> {q.type}
                    </td>
                    <td className={`num ${q.position > 0 ? "bid" : q.position < 0 ? "ask" : "muted"}`}>
                      {q.position === 0 ? "·" : num(q.position, 1)}
                    </td>
                    <td className="num muted">{price(q.bid)}</td>
                    <td className={`num bid ${bidTouch ? "touch" : ""}`}>{price(q.our_bid)}</td>
                    <td className="num">{eb === null ? "–" : num(eb, 2)}</td>
                    <td className="num">{price(q.theo)}</td>
                    <td className="num">{ea === null ? "–" : num(ea, 2)}</td>
                    <td className={`num ask ${askTouch ? "touch" : ""}`}>{price(q.our_ask)}</td>
                    <td className="num muted">{price(q.ask)}</td>
                    <td className="num">{iv(q.theo_iv)}</td>
                    <td className="num muted">{num(q.trades_per_min, 3)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
