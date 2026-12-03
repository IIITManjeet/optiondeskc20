import { useMemo } from "react";
import { EChart } from "../charts/EChart";
import { heatmapOption, type HeatCell } from "../charts/heatmap";
import { count } from "../lib/format";
import { daysLabels, moneynessLabels, type Research } from "../lib/research";
import { Empty, Panel } from "./Panel";

/**
 * The pooled flow prior: trades per hour per option by days to expiry × distance
 * from the forward. Colour is on a log scale: the busiest buckets trade ~100× the
 * quietest. Buckets with no live options are left blank.
 */
export function PriorHeatmap({ r }: { r: Research }) {
  const option = useMemo(() => {
    const days = daysLabels(r);
    const money = moneynessLabels(r);
    const cells: HeatCell[] = [];
    r.prior.rate_per_min.forEach((row, d) =>
      row.forEach((rate, k) => {
        const exposure = r.prior.option_minutes[d]?.[k] ?? 0;
        if (exposure <= 0 || rate <= 0) return;
        const trades = r.prior.trades_by_bucket[d]?.[k] ?? 0;
        cells.push({
          x: k,
          y: d,
          value: Math.log10(rate),
          label: (60 * rate).toFixed(2),
          tip:
            `${days[d]} × ${money[k]}<br>${(60 * rate).toFixed(3)} trades/hour per option` +
            `<br>${count(trades)} trades in ${count(exposure)} option-minutes`,
        });
      }),
    );
    if (!cells.length) return null;
    const vals = cells.map((c) => c.value);
    return heatmapOption({
      xLabels: money,
      yLabels: days,
      xName: "|ln K/F|",
      cells,
      min: Math.min(...vals),
      max: Math.max(...vals),
    });
  }, [r]);
  const minutes = r.sessions.reduce((a, s) => a + s.minutes, 0);
  const trades = r.sessions.reduce((a, s) => a + s.trades, 0);
  return (
    <Panel
      title="Flow prior"
      className="r-prior"
      right={
        <span className="muted">
          trades/hour per option · {r.sessions.length} sessions, {Math.round(minutes)} min, {count(trades)} trades ·
          shrunk by {count(r.prior.shrink_option_minutes)}
        </span>
      }
    >
      {option ? <EChart option={option} /> : <Empty>No prior</Empty>}
    </Panel>
  );
}
