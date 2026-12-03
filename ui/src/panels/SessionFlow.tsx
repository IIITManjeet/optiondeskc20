import { useMemo } from "react";
import { EChart } from "../charts/EChart";
import { heatmapOption, type HeatCell } from "../charts/heatmap";
import { bucketed, daysLabels, daysShares, sessionLabel, type Research } from "../lib/research";
import { Empty, Panel } from "./Panel";

/**
 * Where each session's trades landed by days to expiry, as a share of its trades.
 * Shows why a single-session prior fails: the busy expiries move between days.
 */
export function SessionFlow({ r }: { r: Research }) {
  const option = useMemo(() => {
    const days = daysLabels(r);
    const sessions = r.sessions.filter((s) => bucketed(s) > 0);
    const labels = sessions.map(sessionLabel);
    const cells: HeatCell[] = [];
    sessions.forEach((s, y) =>
      daysShares(s).forEach((share, x) =>
        cells.push({
          x,
          y,
          value: share,
          label: share > 0 ? String(Math.round(100 * share)) : "",
          tip: `${labels[y]} UTC, ${days[x]}<br>${s.trades_by_days[x]} of ${bucketed(s)} trades (${(100 * share).toFixed(1)}%)`,
        }),
      ),
    );
    return cells.length
      ? heatmapOption({ xLabels: days, yLabels: labels, xName: "days to expiry", cells, min: 0, max: 0.6, left: 96 })
      : null;
  }, [r]);
  return (
    <Panel title="Flow by session" className="r-flow" right={<span className="muted">% of each session's trades</span>}>
      {option ? <EChart option={option} /> : <Empty>No sessions with trades</Empty>}
    </Panel>
  );
}
