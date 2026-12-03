import { count, num } from "../../lib/format";
import { sortedRejects } from "../../lib/mm";
import { Panel } from "../../panels/Panel";
import type { MmStatus } from "../mmTypes";

const pct = (x: number) => `${num(100 * x, 1)}%`;

/** How well the quotes tracked what we wanted, where the budget went, and rejects. */
export function MmQuality({ status, dim }: { status: MmStatus; dim: boolean }) {
  const q = status.quality;
  const rejects = sortedRejects(status.rejects);
  const stats: [string, string, string?][] = [
    ["quotes up", pct(q.quotes_up), "share of the sides we want shown that have an order resting"],
    ["off target", `${num(q.off_target_vol, 2)} vol pts`, "average distance of resting price from the wanted one"],
    ["too generous", pct(q.too_generous), "share resting on the side that gets picked off"],
    ["deferred", count(q.deferred), "updates the allocator left for a later cycle"],
    ["requests", count(q.requests)],
    ["to <2-day options", pct(q.short_dated_share)],
    ["trades in quoted", count(q.trades_quoted)],
    ["…at our price", count(q.trades_at_quote)],
    ["edge at fill", q.edge_at_fill_vol === null ? "–" : `${num(q.edge_at_fill_vol, 2)} vol pts`],
  ];
  return (
    <Panel title="Quote quality" dim={dim} className="mm-quality">
      <dl className="stats">
        {stats.map(([k, v, help]) => (
          <div key={k} title={help}>
            <dt>{k}</dt>
            <dd className="num">{v}</dd>
          </div>
        ))}
        {q.markouts.map((m) => (
          <div key={m.horizon_s} title="fills against the mid this long after, quantity-weighted">
            <dt>mark-out {m.horizon_s}s</dt>
            <dd className={`num ${m.vol === null ? "" : m.vol > 0 ? "bid" : "ask"}`}>
              {m.vol === null ? "–" : `${num(m.vol, 2)} vol pts`}
            </dd>
          </div>
        ))}
      </dl>
      <h3 className="sub">Rejects</h3>
      {rejects.length === 0 ? (
        <div className="muted pad">none</div>
      ) : (
        <dl className="stats">
          {rejects.map((r) => (
            <div key={`${r.exchange}-${r.reason}`}>
              <dt>
                {r.reason} <span className="muted">{r.exchange ? "exchange" : "our gate"}</span>
              </dt>
              <dd className="num">{count(r.n)}</dd>
            </div>
          ))}
        </dl>
      )}
    </Panel>
  );
}
